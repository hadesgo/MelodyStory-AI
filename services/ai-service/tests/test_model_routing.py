from __future__ import annotations

import asyncio
import json

import pytest

from app.adapters import LocalProceduralImageAdapter, LocalProceduralVideoAdapter
from app.comfy import ComfyUIAdapter
from app.errors import ServiceError
from app.model_registry import ModelRegistry, RegisteredModel
from app.schemas import GenerateImageRequest, GenerateVideoRequest, ModelRegisterRequest, ModelUpdateRequest


def _registry(tmp_path, vram: float = 0) -> ModelRegistry:
    return ModelRegistry(
        tmp_path / "state",
        [LocalProceduralImageAdapter(), LocalProceduralVideoAdapter("ffmpeg")],
        vram_probe=lambda: vram,
    )


def _register_loaded(registry: ModelRegistry, **overrides):
    payload = {
        "name": "测试图像模型",
        "provider": "本地测试",
        "model_type": "image",
        "adapter_type": "comfyui",
        "deployment_type": "local",
        "endpoint": "http://127.0.0.1:8188",
        "model_name": "test-checkpoint.safetensors",
        "quality_tier": "standard",
        "estimated_cost_usd": 0.2,
        "expected_latency_seconds": 8,
        **overrides,
    }
    model = asyncio.run(registry.register(ModelRegisterRequest(**payload)))
    registry._loaded.add(str(model["id"]))
    return model


def test_draft_routing_selects_the_free_loaded_local_engine_and_records_why(tmp_path):
    registry = _registry(tmp_path)
    routed = asyncio.run(
        registry.route_model("image", "draft", 0, {"width": 1280, "height": 720})
    )
    assert routed["model"]["id"] == "local-procedural-v1:image"
    assert routed["routing"] == {
        "policy": "auto",
        "task_type": "image",
        "requested_tier": "draft",
        "selected_model_id": "local-procedural-v1",
        "selected_model_record_id": "local-procedural-v1:image",
        "selected_quality_tier": "draft",
        "deployment_type": "local",
        "estimated_cost_usd": 0.0,
        "max_cost_usd": 0,
        "reason": "自动路由选择本地模型「离线概念帧引擎」：满足draft档能力要求、单任务费用不超过 $0.00",
    }


def test_standard_routing_prefers_local_over_cheaper_cloud_and_enforces_cost_cap(tmp_path):
    registry = _registry(tmp_path)
    local = _register_loaded(registry, estimated_cost_usd=0.3, expected_latency_seconds=12)
    cloud = _register_loaded(
        registry,
        name="云端标准模型",
        deployment_type="cloud",
        endpoint="https://models.example.test/v1",
        estimated_cost_usd=0.1,
        expected_latency_seconds=1,
    )

    preferred = asyncio.run(registry.route_model("image", "standard", 0.4))
    assert preferred["model"]["id"] == local["id"]
    assert preferred["routing"]["deployment_type"] == "local"
    assert preferred["routing"]["estimated_cost_usd"] == 0.3

    registry._loaded.discard(str(local["id"]))
    cloud_only = asyncio.run(registry.route_model("image", "standard", 0.2))
    assert cloud_only["model"]["id"] == cloud["id"]
    assert cloud_only["routing"]["deployment_type"] == "cloud"

    with pytest.raises(ServiceError) as error:
        asyncio.run(registry.route_model("image", "standard", 0.05))
    assert error.value.code == "MODEL_BUDGET_EXCEEDED"
    assert error.value.details == {"required_cost_usd": 0.1, "max_cost_usd": 0.05}


def test_routing_prefers_the_closest_tier_before_local_deployment(tmp_path):
    registry = _registry(tmp_path)
    local_cinematic = _register_loaded(
        registry,
        name="本地电影级",
        quality_tier="cinematic",
        estimated_cost_usd=0.8,
        expected_latency_seconds=1,
    )
    cloud_standard = _register_loaded(
        registry,
        name="云端标准级",
        deployment_type="cloud",
        endpoint="https://models.example.test/v1",
        quality_tier="standard",
        estimated_cost_usd=0.1,
        expected_latency_seconds=4,
    )

    routed = asyncio.run(
        registry.route_model("image", "standard", 1.0, {"width": 512, "height": 512})
    )
    assert routed["model"]["id"] == cloud_standard["id"]
    assert routed["routing"]["selected_quality_tier"] == "standard"
    assert routed["model"]["id"] != local_cinematic["id"]


def test_routing_enforces_exact_video_resolution_and_frame_rate_capabilities(tmp_path):
    registry = _registry(tmp_path)
    video = _register_loaded(
        registry,
        name="Nunchux LTX",
        provider="Nunchux",
        model_type="video",
        adapter_type="nunchux",
        deployment_type="cloud",
        endpoint="https://api.nunchux.example/v1",
        model_name="nunchux-ltx-2.5-video",
        generation_mode="text_to_video",
        credential_env="NUNCHUX_API_KEY",
        estimated_cost_usd=0.5,
    )

    with pytest.raises(ServiceError) as unsupported_size:
        asyncio.run(
            registry.route_model(
                "video",
                "standard",
                1.0,
                {
                    "generation_mode": "text_to_video",
                    "duration": 4,
                    "width": 960,
                    "height": 540,
                    "fps": 24,
                },
            )
        )
    assert unsupported_size.value.code == "MODEL_UNAVAILABLE"

    routed = asyncio.run(
        registry.route_model(
            "video",
            "standard",
            1.0,
            {
                "generation_mode": "text_to_video",
                "duration": 4,
                "width": 1280,
                "height": 720,
                "fps": 24,
            },
        )
    )
    assert routed["model"]["id"] == video["id"]

    with pytest.raises(ServiceError) as unsupported_fps:
        asyncio.run(
            registry.route_model(
                "video",
                "standard",
                1.0,
                {
                    "generation_mode": "text_to_video",
                    "duration": 4,
                    "width": 1280,
                    "height": 720,
                    "fps": 30,
                },
            )
        )
    assert unsupported_fps.value.code == "MODEL_UNAVAILABLE"


def test_generate_video_auto_route_rejects_incompatible_nunchux_request_before_dispatch(tmp_path):
    registry = _registry(tmp_path)
    _register_loaded(
        registry,
        name="Nunchux LTX",
        provider="Nunchux",
        model_type="video",
        adapter_type="nunchux",
        deployment_type="cloud",
        endpoint="https://api.nunchux.example/v1",
        model_name="nunchux-ltx-2.5-video",
        generation_mode="text_to_video",
        credential_env="NUNCHUX_API_KEY",
        estimated_cost_usd=0.5,
    )
    request = GenerateVideoRequest(
        project_id="project-routing",
        project_dir=str(tmp_path),
        shot_id="shot-routing",
        shot_code="S001",
        prompt="rain on an old station platform",
        generation_mode="text_to_video",
        duration=4,
        fps=24,
        width=960,
        height=540,
        quality_tier="standard",
        max_cost_usd=1.0,
    )

    async def progress(_value, _stage, _message):
        return None

    with pytest.raises(ServiceError) as error:
        asyncio.run(registry.generate_video(request, progress))
    assert error.value.code == "MODEL_UNAVAILABLE"


def test_routing_does_not_downgrade_tier_or_ignore_vram_and_capabilities(tmp_path):
    registry = _registry(tmp_path, vram=8)
    video = _register_loaded(
        registry,
        name="本地视频",
        model_type="video",
        quality_tier="cinematic",
        estimated_cost_usd=0.8,
        min_vram_gb=12,
        workflow_json={"1": {"class_type": "Video", "inputs": {"prompt": "{{prompt}}"}}},
    )

    with pytest.raises(ServiceError) as no_capability:
        asyncio.run(registry.route_model("video", "standard", 1, {"generation_mode": "image_to_video"}))
    assert no_capability.value.code == "MODEL_UNAVAILABLE"

    with pytest.raises(ServiceError) as no_vram:
        asyncio.run(registry.route_model("video", "cinematic", 1, {"generation_mode": "text_to_video"}))
    assert no_vram.value.code == "MODEL_UNAVAILABLE"

    registry._available_vram = 16
    routed = asyncio.run(registry.route_model("video", "cinematic", 1, {"generation_mode": "text_to_video", "duration": 20}))
    assert routed["model"]["id"] == video["id"]
    assert routed["routing"]["selected_quality_tier"] == "cinematic"

    with pytest.raises(ServiceError) as cap:
        asyncio.run(registry.route_model("video", "cinematic", 0.5, {"generation_mode": "text_to_video", "duration": 20}))
    assert cap.value.code == "MODEL_BUDGET_EXCEEDED"


def test_generation_result_persists_auto_routing_provenance(tmp_path):
    registry = _registry(tmp_path)
    request = GenerateImageRequest(
        project_id="project-routing",
        project_dir=str(tmp_path),
        shot_id="shot-routing",
        shot_code="S001",
        prompt="雨夜站台上的一束暖光",
        parameters={"width": 320, "height": 256, "seed": 7},
        quality_tier="draft",
        max_cost_usd=0,
    )

    async def progress(_value, _stage, _message):
        return None

    result = asyncio.run(registry.generate_image(request, progress))
    assert result["model_id"] == "local-procedural-v1"
    assert result["routing"]["policy"] == "auto"
    assert result["routing"]["selected_model_id"] == "local-procedural-v1"
    assert (tmp_path / result["relative_path"]).is_file()


def test_routing_rejects_candidates_that_would_silently_ignore_prompt_controls(tmp_path):
    registry = _registry(tmp_path)
    with pytest.raises(ServiceError) as no_seed_capable_video:
        asyncio.run(
            registry.route_model(
                "video",
                "draft",
                requirements={"generation_mode": "image_to_video", "seed_required": True},
            )
        )
    assert no_seed_capable_video.value.code == "MODEL_UNAVAILABLE"

    capable = _register_loaded(registry)
    routed = asyncio.run(
        registry.route_model(
            "image",
            "draft",
            requirements={"negative_prompt_required": True, "seed_required": True},
        )
    )
    assert routed["model"]["id"] == capable["id"]
    assert routed["routing"]["selected_quality_tier"] == "standard"


def test_unregistered_cost_is_unknown_and_cannot_bypass_a_budget(tmp_path):
    registry = _registry(tmp_path)
    model = _register_loaded(registry, estimated_cost_usd=None)
    with pytest.raises(ServiceError) as auto_budget:
        asyncio.run(registry.route_model("image", "standard", 0))
    assert auto_budget.value.code == "MODEL_BUDGET_EXCEEDED"
    assert auto_budget.value.details == {
        "required_cost_usd": None,
        "max_cost_usd": 0,
        "unregistered_cost_models": [str(model["id"])],
    }

    routed = asyncio.run(registry.route_model("image", "standard"))
    assert routed["model"]["id"] == model["id"]
    assert routed["routing"]["estimated_cost_usd"] is None

    with pytest.raises(ServiceError) as explicit_budget:
        asyncio.run(registry.routing_for_model(str(model["id"]), "image", 0))
    assert explicit_budget.value.code == "MODEL_BUDGET_EXCEEDED"
    assert explicit_budget.value.details["required_cost_usd"] is None


def test_local_and_comfy_adapters_reject_prompt_controls_their_capabilities_do_not_support(tmp_path):
    registry = _registry(tmp_path)
    local_image = GenerateImageRequest(
        project_id="project-controls",
        project_dir=str(tmp_path),
        shot_id="shot-controls",
        shot_code="S001",
        prompt="雨夜站台",
        negative_prompt="不能被静默丢弃的反向约束",
        parameters={"width": 256, "height": 256, "seed": -1},
        model_id="local-procedural-v1",
    )

    async def progress(_value, _stage, _message):
        return None

    with pytest.raises(ServiceError) as local_negative:
        asyncio.run(registry.generate_image(local_image, progress))
    assert local_negative.value.code == "INVALID_REQUEST"
    local_video = GenerateVideoRequest(
        project_id="project-controls",
        project_dir=str(tmp_path),
        shot_id="shot-controls",
        shot_code="S001",
        prompt="缓慢推进",
        source_image="assets/generated/images/missing.png",
        parameters={"seed": 7},
        model_id="local-procedural-v1",
    )
    with pytest.raises(ServiceError) as local_seed:
        asyncio.run(registry.generate_video(local_video, progress))
    assert local_seed.value.code == "INVALID_REQUEST"

    record = RegisteredModel(
        id="comfy-prompt-only",
        name="只接收提示词的工作流",
        provider="ComfyUI",
        model_type="image",
        model_version="1",
        deployment_type="local",
        endpoint="http://127.0.0.1:8188",
        model_name="workflow",
        credential_env=None,
        enabled=True,
        created_at="2026-01-01T00:00:00Z",
        updated_at="2026-01-01T00:00:00Z",
        adapter_type="comfyui",
        workflow_json={"1": {"class_type": "PromptOnly", "inputs": {"prompt": "{{prompt}}"}}},
    )
    adapter = ComfyUIAdapter(record)
    unsupported_negative = GenerateImageRequest(
        project_id="project-controls",
        project_dir=str(tmp_path),
        shot_id="shot-controls",
        shot_code="S001",
        prompt="雨夜站台",
        negative_prompt="水印",
        model_id=record.id,
    )
    with pytest.raises(ServiceError) as comfy_negative:
        asyncio.run(adapter.validate_input(unsupported_negative))
    assert comfy_negative.value.code == "INVALID_REQUEST"
    unsupported_seed = GenerateImageRequest(
        project_id="project-controls",
        project_dir=str(tmp_path),
        shot_id="shot-controls",
        shot_code="S001",
        prompt="雨夜站台",
        parameters={"seed": 7},
        model_id=record.id,
    )
    with pytest.raises(ServiceError) as comfy_seed:
        asyncio.run(adapter.validate_input(unsupported_seed))
    assert comfy_seed.value.code == "INVALID_REQUEST"


def test_explicit_model_cannot_bypass_the_same_budget_guard(tmp_path):
    registry = _registry(tmp_path)
    model = _register_loaded(registry, estimated_cost_usd=0.75)
    with pytest.raises(ServiceError) as error:
        asyncio.run(registry.routing_for_model(str(model["id"]), "image", 0.5))
    assert error.value.code == "MODEL_BUDGET_EXCEEDED"


def test_legacy_model_registry_records_receive_safe_routing_defaults(tmp_path):
    state = tmp_path / "state"
    state.mkdir()
    legacy = {
        "id": "legacy-text",
        "name": "旧版文本模型",
        "provider": "测试",
        "model_type": "text",
        "model_version": "1",
        "deployment_type": "local",
        "endpoint": "http://127.0.0.1:9/v1",
        "model_name": "legacy-chat",
        "credential_env": None,
        "enabled": True,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    (state / "models.json").write_text(json.dumps([legacy]), "utf-8")
    registry = _registry(tmp_path)
    record = registry._records["legacy-text"]
    assert record.quality_tier == "standard"
    assert record.estimated_cost_usd is None
    assert record.expected_latency_seconds == 0
    assert record.min_vram_gb == 0
    assert record.license_name == ""
    public = asyncio.run(registry.get_model("legacy-text"))
    assert public["quality_tier"] == "standard"
    assert public["estimated_cost_usd"] is None


def test_routing_metadata_updates_without_unloading_and_survives_restart(tmp_path):
    registry = _registry(tmp_path)
    model = _register_loaded(registry, estimated_cost_usd=0.2, expected_latency_seconds=9)
    updated = asyncio.run(
        registry.update(
            str(model["id"]),
            ModelUpdateRequest(
                quality_tier="cinematic",
                estimated_cost_usd=0.75,
                expected_latency_seconds=4.5,
                min_vram_gb=10,
                license_name="Only for audit tests",
            ),
        )
    )
    assert updated["loaded"] is True
    assert updated["status"] == "available"
    assert updated["quality_tier"] == "cinematic"
    assert updated["estimated_cost_usd"] == 0.75
    assert updated["expected_latency_seconds"] == 4.5
    assert updated["min_vram_gb"] == 10
    assert updated["license_name"] == "Only for audit tests"

    reopened = _registry(tmp_path)
    persisted = reopened._records[str(model["id"])]
    assert persisted.quality_tier == "cinematic"
    assert persisted.estimated_cost_usd == 0.75
    assert persisted.expected_latency_seconds == 4.5
    assert persisted.min_vram_gb == 10
    assert persisted.license_name == "Only for audit tests"


def test_corrupt_model_registry_recovers_from_previous_complete_snapshot(tmp_path):
    registry = _registry(tmp_path)
    model = _register_loaded(registry)
    asyncio.run(
        registry.update(
            str(model["id"]),
            ModelUpdateRequest(license_name="updated"),
        )
    )
    models_file = tmp_path / "state" / "models.json"
    backup_file = tmp_path / "state" / "models.json.bak"
    assert backup_file.is_file()
    models_file.write_text("{broken", "utf-8")

    recovered = _registry(tmp_path)
    assert str(model["id"]) in recovered._records
    assert json.loads(models_file.read_text("utf-8"))


def test_unrecoverable_model_registry_fails_closed(tmp_path):
    state = tmp_path / "state"
    state.mkdir()
    (state / "models.json").write_text("{broken", "utf-8")
    with pytest.raises(RuntimeError, match="模型注册表损坏"):
        _registry(tmp_path)
