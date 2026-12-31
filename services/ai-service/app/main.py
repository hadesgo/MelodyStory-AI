from __future__ import annotations

import asyncio
import os
import platform
import shutil
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import Depends, FastAPI, Header, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from . import __version__
from .adapters import LocalProceduralImageAdapter, LocalProceduralVideoAdapter
from .config import Settings
from .creative import (
    generate_story,
    generate_story_with_model,
    generate_storyboard,
    generate_visual_bible,
    regenerate_shot,
    rewrite_story_locally,
    rewrite_story_with_model,
)
from .errors import ServiceError
from .media import analyze_audio, probe_audio
from .model_registry import ModelRegistry
from .protocol import fail, new_id, ok, terminate_process, utc_now
from .renderer import render_movie
from .schemas import (
    AnalysisPatch,
    AnalyzeRequest,
    GenerateImageRequest,
    GenerateVideoRequest,
    MusicAnalysis,
    ModelRegisterRequest,
    ModelUpdateRequest,
    ProbeAudioRequest,
    RenderRequest,
    ShotRegenerateRequest,
    Story,
    StoryGenerateRequest,
    StoryPatch,
    StoryRewriteRequest,
    Storyboard,
    StoryboardGenerateRequest,
    VisualBible,
    VisualGenerateRequest,
    VisualPatch,
)
from .tasks import TaskManager, TaskRecord


class EventHub:
    def __init__(self) -> None:
        self.queues: set[asyncio.Queue[dict[str, Any]]] = set()
        self.sequence = 0

    def publish(self, task: TaskRecord) -> None:
        self.sequence += 1
        event_type = {"queued": "task.queued", "running": "task.started" if task.progress == 0 else "task.progress", "completed": "task.completed", "failed": "task.failed", "cancelled": "task.cancelled"}.get(task.status, "task.progress")
        event = {"event_id": new_id(), "event_type": event_type, "protocol_version": "v1", "project_id": task.project_id, "task_id": task.id, "timestamp": utc_now(), "sequence": self.sequence, "data": {"progress": task.progress, "stage": task.stage, "message": task.message, "status": task.status}}
        for queue in tuple(self.queues):
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass


class AnalyticsStore:
    def __init__(self) -> None:
        self.analyses: dict[str, MusicAnalysis] = {}
        self.stories: dict[str, Story] = {}
        self.bibles: dict[str, VisualBible] = {}
        self.storyboards: dict[str, Storyboard] = {}


def _find_model(store: dict[str, Any], model_id: str, code: str, tasks: TaskManager, result_key: str | None = None):
    if model_id in store:
        return store[model_id]
    # Results survive a service restart in the task cache, which also preserves GET semantics.
    for task in tasks.list():
        if task.result and isinstance(task.result, dict):
            candidate = task.result
            if candidate.get("id") == model_id:
                return candidate
            if result_key and isinstance(candidate.get(result_key), dict) and candidate[result_key].get("id") == model_id:
                return candidate[result_key]
    raise ServiceError(code, "结果不存在", 404)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    hub = EventHub()
    stores = AnalyticsStore()
    image_adapter = LocalProceduralImageAdapter()
    video_adapter = LocalProceduralVideoAdapter(settings.ffmpeg)
    model_registry = ModelRegistry(settings.state_dir, [image_adapter, video_adapter], settings.ffprobe)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        tasks = TaskManager(
            settings.state_dir,
            settings.max_workers,
            settings.task_timeout_seconds,
        )
        tasks.on_change = hub.publish
        app.state.tasks = tasks
        yield
        await tasks.shutdown()

    app = FastAPI(title="MelodyStory AI Service", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.stores = stores
    app.state.model_registry = model_registry

    def get_tasks(request: Request) -> TaskManager:
        return request.app.state.tasks

    async def authorize(
        x_session_token: str | None = Header(default=None),
        x_protocol_version: str | None = Header(default=None),
    ) -> None:
        if settings.session_token and x_session_token != settings.session_token:
            raise ServiceError("INVALID_REQUEST", "本地会话凭证无效", 401)
        if x_protocol_version not in {None, "v1"}:
            raise ServiceError("INVALID_REQUEST", "不支持的协议版本", 400)

    @app.exception_handler(ServiceError)
    async def service_error(request: Request, exc: ServiceError):
        return fail(request, exc.code, exc.message, exc.details, exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        safe_errors = [{"loc": list(error.get("loc", [])), "msg": error.get("msg", ""), "type": error.get("type", "")} for error in exc.errors()]
        return fail(request, "INVALID_SCHEMA", "请求数据结构校验失败", {"errors": safe_errors}, 422)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        return fail(request, "INTERNAL_ERROR", "服务内部错误", {}, 500)

    @app.get("/api/v1/health")
    async def health():
        return {"status": "healthy", "service": "ai-service", "version": __version__, "protocol_version": "v1"}

    @app.get("/api/v1/system/resources", dependencies=[Depends(authorize)])
    async def resources(request: Request):
        memory = {"total": 0, "available": 0}
        try:
            if os.name == "nt":
                import ctypes

                class MemoryStatus(ctypes.Structure):
                    _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong), ("total", ctypes.c_ulonglong), ("available", ctypes.c_ulonglong), ("total_page", ctypes.c_ulonglong), ("available_page", ctypes.c_ulonglong), ("total_virtual", ctypes.c_ulonglong), ("available_virtual", ctypes.c_ulonglong), ("available_extended", ctypes.c_ulonglong)]

                status = MemoryStatus()
                status.length = ctypes.sizeof(MemoryStatus)
                if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                    memory = {"total": status.total, "available": status.available}
        except Exception:
            pass
        gpu: list[dict[str, Any]] = []
        nvidia_smi = shutil.which("nvidia-smi")
        if nvidia_smi:
            proc = None
            try:
                proc = await asyncio.create_subprocess_exec(nvidia_smi, "--query-gpu=name,memory.total,memory.free,utilization.gpu", "--format=csv,noheader,nounits", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
                stdout, _ = await asyncio.wait_for(proc.communicate(), 3)
                for line in stdout.decode(errors="replace").splitlines():
                    parts = [part.strip() for part in line.split(",")]
                    if len(parts) == 4:
                        gpu.append({"name": parts[0], "vram_total": int(float(parts[1])) * 1024 * 1024, "vram_free": int(float(parts[2])) * 1024 * 1024, "utilization": float(parts[3])})
            except Exception:
                if proc is not None:
                    await terminate_process(proc)
        return ok({"cpu": {"logical_cores": os.cpu_count() or 1, "architecture": platform.machine()}, "memory": memory, "gpu": gpu, "ffmpeg": bool(shutil.which(settings.ffmpeg))}, request)

    @app.post("/api/v1/projects/{project_id}/music/analyze", dependencies=[Depends(authorize)])
    async def start_analysis(
        project_id: str,
        payload: AnalyzeRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        tasks = get_tasks(request)

        async def work(progress):
            await progress(8, "decoding", "解码音频信号")
            result = await analyze_audio(payload.audio_path, payload.audio_asset_id, payload.lyrics_text, payload.options, settings)
            await progress(92, "publishing", "整理分析结果")
            stores.analyses[result.id] = result
            return result.model_dump(mode="json")

        task = await tasks.submit(project_id, "music_analysis", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.post("/api/v1/media/probe", dependencies=[Depends(authorize)])
    async def audio_probe(payload: ProbeAudioRequest, request: Request):
        return ok(await probe_audio(payload.audio_path, settings), request)

    @app.get("/api/v1/music/analysis/{analysis_id}", dependencies=[Depends(authorize)])
    async def get_analysis(analysis_id: str, request: Request):
        value = _find_model(stores.analyses, analysis_id, "PROJECT_NOT_FOUND", get_tasks(request))
        return ok(value.model_dump(mode="json") if isinstance(value, MusicAnalysis) else value, request)

    @app.patch("/api/v1/music/analysis/{analysis_id}", dependencies=[Depends(authorize)])
    async def patch_analysis(analysis_id: str, patch: AnalysisPatch, request: Request):
        current = _find_model(stores.analyses, analysis_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, MusicAnalysis):
            current = MusicAnalysis.model_validate(current)
        data = current.model_dump()
        data.update(patch.model_dump(exclude_unset=True, exclude={"reason"}))
        updated = MusicAnalysis.model_validate(data)
        stores.analyses[analysis_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/projects/{project_id}/stories/generate", dependencies=[Depends(authorize)])
    async def start_story(
        project_id: str,
        payload: StoryGenerateRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.candidate_count != 1:
            raise ServiceError(
                "INVALID_REQUEST",
                "当前故事生成器仅支持单候选；多候选对比尚未接入",
                422,
            )
        tasks = get_tasks(request)

        async def work(progress):
            await progress(18, "outlining", "梳理歌曲主题与人物弧线")
            analysis = payload.analysis
            if analysis is None:
                stored = _find_model(stores.analyses, payload.analysis_id or "", "PROJECT_NOT_FOUND", tasks)
                analysis = stored if isinstance(stored, MusicAnalysis) else MusicAnalysis.model_validate(stored)
            selected_model_id = payload.model_id
            routing: dict[str, Any] | None = None
            if selected_model_id:
                routing = await model_registry.routing_for_model(selected_model_id, "text", payload.max_cost_usd)
            elif payload.quality_tier:
                await progress(28, "routing", f"按 {payload.quality_tier} 档筛选已加载的文本模型")
                routed = await model_registry.route_model("text", payload.quality_tier, payload.max_cost_usd)
                selected_model_id = str(routed["model"]["id"])
                routing = routed["routing"]
            if selected_model_id:
                await progress(38, "model", "调用已选择的文本模型生成故事")
                story = await generate_story_with_model(analysis, payload, model_registry, selected_model_id)
                if payload.quality_tier or payload.max_cost_usd is not None:
                    story.generation_meta["routing"] = routing
            else:
                story = generate_story(analysis, payload)
            await progress(85, "validating", "校验故事结构与音乐映射")
            stores.stories[story.id] = story
            return story.model_dump(mode="json")

        task = await tasks.submit(project_id, "story_generation", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.post("/api/v1/projects/{project_id}/stories/rewrite", dependencies=[Depends(authorize)])
    async def start_story_rewrite(
        project_id: str,
        payload: StoryRewriteRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.story.is_locked:
            raise ServiceError("TASK_CONFLICT", "故事已锁定；请先由桌面端解锁并创建新版本", 409)
        tasks = get_tasks(request)

        async def work(progress):
            await progress(20, "reviewing", "读取当前故事与待重写部分")
            if payload.analysis is None:
                raise ServiceError("INVALID_REQUEST", "局部重写需要携带音乐分析上下文", 422)
            if payload.model_id:
                await progress(45, "model", "调用已选择的文本模型重写指定部分")
                story = await rewrite_story_with_model(payload.story, payload, payload.analysis, model_registry, payload.model_id)
            else:
                story = rewrite_story_locally(payload.story, payload, payload.analysis)
            await progress(90, "validating", "校验局部重写未破坏人物与音乐引用")
            stores.stories[story.id] = story
            return story.model_dump(mode="json")

        task = await tasks.submit(project_id, "story_rewrite", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.get("/api/v1/stories/{story_id}", dependencies=[Depends(authorize)])
    async def get_story(story_id: str, request: Request):
        value = _find_model(stores.stories, story_id, "PROJECT_NOT_FOUND", get_tasks(request))
        return ok(value.model_dump(mode="json") if isinstance(value, Story) else value, request)

    @app.patch("/api/v1/stories/{story_id}", dependencies=[Depends(authorize)])
    async def patch_story(story_id: str, patch: StoryPatch, request: Request):
        current = _find_model(stores.stories, story_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, Story):
            current = Story.model_validate(current)
        if current.is_locked:
            raise ServiceError("TASK_CONFLICT", "故事已锁定；请先由桌面端解锁并创建新版本", 409)
        data = current.model_dump()
        data.update(patch.model_dump(exclude_unset=True, exclude={"change_summary"}))
        updated = Story.model_validate(data)
        stores.stories[story_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/stories/{story_id}/approve", dependencies=[Depends(authorize)])
    async def approve_story(story_id: str, request: Request):
        current = _find_model(stores.stories, story_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, Story):
            current = Story.model_validate(current)
        updated = current.model_copy(update={"status": "approved", "is_locked": True})
        stores.stories[story_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/projects/{project_id}/visual-bibles/generate", dependencies=[Depends(authorize)])
    async def start_visual(
        project_id: str,
        payload: VisualGenerateRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        tasks = get_tasks(request)

        async def work(progress):
            await progress(20, "art_direction", "建立色彩、光影与材质规则")
            story = payload.story
            if story is None:
                stored = _find_model(stores.stories, payload.story_id or "", "PROJECT_NOT_FOUND", tasks)
                story = stored if isinstance(stored, Story) else Story.model_validate(stored)
            bible = generate_visual_bible(story, payload)
            await progress(86, "consistency", "固定角色与场景的连续性锚点")
            stores.bibles[bible.id] = bible
            return bible.model_dump(mode="json")

        task = await tasks.submit(project_id, "visual_bible_generation", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.get("/api/v1/visual-bibles/{bible_id}", dependencies=[Depends(authorize)])
    async def get_visual(bible_id: str, request: Request):
        value = _find_model(stores.bibles, bible_id, "PROJECT_NOT_FOUND", get_tasks(request))
        return ok(value.model_dump(mode="json") if isinstance(value, VisualBible) else value, request)

    @app.patch("/api/v1/visual-bibles/{bible_id}", dependencies=[Depends(authorize)])
    async def patch_visual(bible_id: str, patch: VisualPatch, request: Request):
        current = _find_model(stores.bibles, bible_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, VisualBible):
            current = VisualBible.model_validate(current)
        if current.is_locked:
            raise ServiceError("TASK_CONFLICT", "视觉规范已锁定", 409)
        data = current.model_dump()
        data.update(patch.model_dump(exclude_unset=True, exclude={"change_summary"}))
        updated = VisualBible.model_validate(data)
        stores.bibles[bible_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/visual-bibles/{bible_id}/approve", dependencies=[Depends(authorize)])
    async def approve_visual(bible_id: str, request: Request):
        current = _find_model(stores.bibles, bible_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, VisualBible):
            current = VisualBible.model_validate(current)
        updated = current.model_copy(update={"status": "approved", "is_locked": True})
        stores.bibles[bible_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/projects/{project_id}/storyboards/generate", dependencies=[Depends(authorize)])
    async def start_storyboard(
        project_id: str,
        payload: StoryboardGenerateRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        tasks = get_tasks(request)

        async def work(progress):
            await progress(12, "beat_mapping", "将叙事节拍对齐音乐结构")
            board = generate_storyboard(payload)
            await progress(88, "prompting", "写入角色、场景连续性与镜头提示词")
            stores.storyboards[board.id] = board
            return board.model_dump(mode="json")

        task = await tasks.submit(project_id, "storyboard_generation", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.post("/api/v1/shots/{shot_id}/regenerate", dependencies=[Depends(authorize)])
    async def start_shot_regeneration(
        shot_id: str,
        payload: ShotRegenerateRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.shot.id != shot_id or not payload.project_id.strip():
            raise ServiceError("INVALID_REQUEST", "镜头请求 ID 不一致", 400)
        if payload.shot.is_locked:
            raise ServiceError("TASK_CONFLICT", "镜头已锁定；请先由桌面端解锁", 409)
        tasks = get_tasks(request)

        async def work(progress):
            await progress(18, "reviewing", "读取当前镜头、故事事件与视觉规范")
            shot = regenerate_shot(payload)
            await progress(84, "prompting", "重写构图、动作与连续性提示词")
            stored = stores.storyboards.get(payload.shot.storyboard_id)
            if isinstance(stored, Storyboard):
                updated_shots = [shot if item.id == shot.id else item for item in stored.shots]
                stores.storyboards[stored.id] = stored.model_copy(update={"shots": updated_shots})
            return shot.model_dump(mode="json")

        task = await tasks.submit(
            payload.project_id,
            "shot_regeneration",
            work,
            idempotency_key=idempotency_key,
        )
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.get("/api/v1/storyboards/{storyboard_id}", dependencies=[Depends(authorize)])
    async def get_storyboard(storyboard_id: str, request: Request):
        value = _find_model(stores.storyboards, storyboard_id, "PROJECT_NOT_FOUND", get_tasks(request))
        return ok(value.model_dump(mode="json") if isinstance(value, Storyboard) else value, request)

    @app.post("/api/v1/storyboards/{storyboard_id}/approve", dependencies=[Depends(authorize)])
    async def approve_storyboard(storyboard_id: str, request: Request):
        current = _find_model(stores.storyboards, storyboard_id, "PROJECT_NOT_FOUND", get_tasks(request))
        if not isinstance(current, Storyboard):
            current = Storyboard.model_validate(current)
        updated = current.model_copy(update={"status": "approved", "is_locked": True})
        stores.storyboards[storyboard_id] = updated
        return ok(updated.model_dump(mode="json"), request)

    @app.post("/api/v1/shots/{shot_id}/images/generate", dependencies=[Depends(authorize)])
    async def generate_image(
        shot_id: str,
        payload: GenerateImageRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.shot_id != shot_id:
            raise ServiceError("INVALID_REQUEST", "镜头 ID 不一致", 400)
        tasks = get_tasks(request)

        async def work(progress):
            await progress(20, "composing", "构建画面构图与光影")
            result = await model_registry.generate_image(payload, progress)
            await progress(90, "saving", "写入关键帧与生成记录")
            return result

        task = await tasks.submit(payload.project_id, "image_generation", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.post("/api/v1/shots/{shot_id}/videos/generate", dependencies=[Depends(authorize)])
    async def generate_video(
        shot_id: str,
        payload: GenerateVideoRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.shot_id != shot_id:
            raise ServiceError("INVALID_REQUEST", "镜头 ID 不一致", 400)
        tasks = get_tasks(request)

        async def work(progress):
            await progress(15, "animating", "准备关键帧与运镜参数")
            result = await model_registry.generate_video(payload, progress)
            await progress(94, "verifying", "校验视频文件可播放性")
            return result

        task = await tasks.submit(payload.project_id, "video_generation", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.post("/api/v1/projects/{project_id}/render", dependencies=[Depends(authorize)])
    async def render(
        project_id: str,
        payload: RenderRequest,
        request: Request,
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ):
        if payload.project_id != project_id:
            raise ServiceError("INVALID_REQUEST", "项目 ID 不一致", 400)
        tasks = get_tasks(request)

        async def work(progress):
            return await render_movie(payload, settings.ffmpeg, progress)

        task = await tasks.submit(project_id, "final_render", work, idempotency_key=idempotency_key)
        return ok({"task_id": task.id, "status": task.status}, request)

    @app.get("/api/v1/models", dependencies=[Depends(authorize)])
    async def list_models(request: Request):
        return ok(await model_registry.list_models(), request)

    @app.post("/api/v1/models/register", dependencies=[Depends(authorize)])
    async def register_model(payload: ModelRegisterRequest, request: Request):
        return ok(await model_registry.register(payload), request)

    @app.get("/api/v1/models/{model_id}", dependencies=[Depends(authorize)])
    async def get_model(model_id: str, request: Request):
        return ok(await model_registry.get_model(model_id), request)

    @app.patch("/api/v1/models/{model_id}", dependencies=[Depends(authorize)])
    async def update_model(model_id: str, payload: ModelUpdateRequest, request: Request):
        return ok(await model_registry.update(model_id, payload), request)

    @app.delete("/api/v1/models/{model_id}", dependencies=[Depends(authorize)])
    async def remove_model(model_id: str, request: Request):
        return ok(model_registry.remove(model_id), request)

    @app.post("/api/v1/models/{model_id}/test", dependencies=[Depends(authorize)])
    async def test_model(model_id: str, request: Request):
        return ok(await model_registry.test(model_id), request)

    @app.get("/api/v1/models/{model_id}/capabilities", dependencies=[Depends(authorize)])
    async def model_capabilities(model_id: str, request: Request):
        return ok(await model_registry.capabilities(model_id), request)

    @app.post("/api/v1/models/{model_id}/load", dependencies=[Depends(authorize)])
    async def load_model(model_id: str, request: Request):
        return ok(await model_registry.load(model_id), request)

    @app.post("/api/v1/models/{model_id}/unload", dependencies=[Depends(authorize)])
    async def unload_model(model_id: str, request: Request):
        return ok(await model_registry.unload(model_id), request)

    @app.get("/api/v1/models/{model_id}/status", dependencies=[Depends(authorize)])
    async def model_status(model_id: str, request: Request):
        return ok(await model_registry.status(model_id), request)

    @app.get("/api/v1/tasks", dependencies=[Depends(authorize)])
    async def list_tasks(request: Request, project_id: str | None = None, status: str | None = None, task_type: str | None = None):
        values = [task.as_dict() for task in get_tasks(request).list(project_id, status, task_type)]
        return ok(values, request)

    @app.get("/api/v1/tasks/{task_id}", dependencies=[Depends(authorize)])
    async def task_get(task_id: str, request: Request):
        return ok(get_tasks(request).get(task_id).as_dict(), request)

    @app.post("/api/v1/tasks/{task_id}/cancel", dependencies=[Depends(authorize)])
    async def task_cancel(task_id: str, request: Request):
        return ok((await get_tasks(request).cancel(task_id)).as_dict(), request)

    @app.post("/api/v1/tasks/{task_id}/retry", dependencies=[Depends(authorize)])
    async def task_retry(task_id: str, request: Request):
        return ok((await get_tasks(request).retry(task_id)).as_dict(), request)

    @app.websocket("/api/v1/events")
    async def events(websocket: WebSocket):
        if settings.session_token and websocket.headers.get("x-session-token") != settings.session_token:
            await websocket.close(code=1008)
            return
        await websocket.accept()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        hub.queues.add(queue)
        try:
            await websocket.send_json({"event_id": new_id(), "event_type": "service.ready", "protocol_version": "v1", "project_id": None, "task_id": None, "timestamp": utc_now(), "sequence": hub.sequence, "data": {"status": "connected"}})
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=20)
                    await websocket.send_json(event)
                except asyncio.TimeoutError:
                    await websocket.send_json({
                        "event_id": new_id(),
                        "event_type": "heartbeat",
                        "protocol_version": "v1",
                        "project_id": None,
                        "task_id": None,
                        "timestamp": utc_now(),
                        "sequence": hub.sequence,
                        "data": {},
                    })
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            hub.queues.discard(queue)

    return app


app = create_app()


def run() -> None:
    uvicorn.run("app.main:app", host="127.0.0.1", port=int(os.getenv("MELODYSTORY_AI_PORT", "8765")), log_level="info")


if __name__ == "__main__":
    run()
