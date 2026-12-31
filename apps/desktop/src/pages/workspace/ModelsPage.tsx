import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Cloud, Cpu, Database, Gauge, HardDrive, Image, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2, Video, X, Zap } from "lucide-react";

import { ProgressBar, StatusPill } from "../../components/primitives";
import { PageHeader } from "../../layout/WorkstationShell";
import { useModels, useResources } from "../../hooks/use-project";
import { api } from "../../services/desktop/api";

const modelIcons = { text: Sparkles, image: Image, video: Video } as const;
const modelScopeDefaults = {
  text: { endpoint: "https://api-inference.modelscope.cn/v1", modelName: "Tencent-Hunyuan/Hy4.1-flash" },
  image: { endpoint: "https://api-inference.modelscope.cn", modelName: "Qwen/Qwen-Image" },
  video: { endpoint: "https://api-inference.modelscope.cn", modelName: "MiniMax/MiniMax-H3" },
} as const;
const nunchuxDefaults = {
  image: { endpoint: "https://api.nunchux.com", modelName: "nunchux-flux.2-klein-4b" },
  video: { endpoint: "https://api.nunchux.com", modelName: "nunchux-ltx-2.5-video" },
} as const;

export function ModelsPage() {
  const models = useModels();
  const resources = useResources();
  const data = resources.data;
  const usedMemory = data ? data.memory.total - data.memory.available : 0;
  const [registering, setRegistering] = useState(false); const [editingRouting, setEditingRouting] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const refresh = () => { void models.refetch(); void resources.refetch(); };
  const load = useMutation({ mutationFn: (id: string) => api.system.modelLoad(id), onSuccess: async () => { await models.refetch(); setMessage("模型已连接并加载，可在故事、画面或视频生成中显式选择"); }, onError: (error) => setMessage(error.message) });
  const unload = useMutation({ mutationFn: (id: string) => api.system.modelUnload(id), onSuccess: async () => { await models.refetch(); setMessage("模型已卸载，新的生成任务不会再调用它"); }, onError: (error) => setMessage(error.message) });
  const test = useMutation({ mutationFn: (model: Record<string, unknown>) => api.system.modelTest(String(model.id)), onSuccess: (result, model) => setMessage(model.adapter_type === "comfyui" ? "ComfyUI 连接测试通过，已收到系统状态" : model.adapter_type === "nunchux" ? "Nunchux 连接测试通过 · " + String((result.account as Record<string, unknown> | undefined)?.plan_level ?? "账户可访问") + " · 剩余 " + String((result.account as Record<string, unknown> | undefined)?.credits_remaining ?? "未知") + " credits" : model.adapter_type === "modelscope" ? "魔塔连接测试通过，发现 " + result.visible_models + " 个可见模型" : "连接测试通过，发现 " + result.visible_models + " 个远端模型"), onError: (error) => setMessage(error.message) });
  const toggle = useMutation({ mutationFn: (model: Record<string, unknown>) => api.system.modelUpdate(String(model.id), { enabled: !model.enabled }), onSuccess: async () => { await models.refetch(); setMessage("模型启用状态已更新"); }, onError: (error) => setMessage(error.message) });
  const remove = useMutation({ mutationFn: (id: string) => api.system.modelRemove(id), onSuccess: async () => { await models.refetch(); setMessage("外部模型配置已移除，环境变量中的凭证未受影响"); }, onError: (error) => setMessage(error.message) });
  return <div className="page-content models-page">
    <PageHeader eyebrow="MODEL REGISTRY · PLUGGABLE ADAPTERS" title="模型管理" description="管理离线适配器、OpenAI 兼容文本模型、魔塔 API-Inference、Nunchux Optimized 图像/视频模型，以及 ComfyUI 工作流。凭证只通过环境变量引用。" actions={<><button className="btn btn-primary" onClick={() => setRegistering(true)}><Plus size={14} />注册外部模型</button><button className="btn btn-secondary" onClick={refresh}><RefreshCw size={14} className={models.isFetching || resources.isFetching ? "spin" : ""} />刷新状态</button></>} />
    {message && <div className="inline-message dismissible">{message}<button onClick={() => setMessage(null)}><X size={13} /></button></div>}
    <div className="resource-banner panel"><div className="resource-head"><span className="stat-icon teal"><Gauge size={17} /></span><div><strong>本机计算资源</strong><span>能力检测基于当前设备，不会假设模型一定能够运行</span></div><StatusPill status={data ? "healthy" : "running"} label={data ? "已检测" : "检测中"} /></div><div className="resource-grid"><div><span><Cpu size={15} />处理器</span><strong>{data?.cpu.logical_cores ?? "—"}<small> 逻辑核心</small></strong><em>{data?.cpu.architecture ?? "—"}</em></div><div><span><HardDrive size={15} />系统内存</span><strong>{(usedMemory / 1_073_741_824).toFixed(1)}<small> / {data ? (data.memory.total / 1_073_741_824).toFixed(0) : "—"} GB</small></strong><ProgressBar value={data && data.memory.total ? usedMemory / data.memory.total * 100 : 0} tone="teal" /></div>{data?.gpu.length ? data.gpu.map((gpu) => <div key={gpu.name}><span><Zap size={15} />图形加速</span><strong>{(gpu.vram_total / 1_073_741_824).toFixed(0)}<small> GB VRAM</small></strong><em>{gpu.name}</em><ProgressBar value={gpu.utilization} /></div>) : <div><span><Zap size={15} />图形加速</span><strong>CPU 模式</strong><em>未检测到 NVIDIA GPU</em></div>}<div><span><Sparkles size={15} />媒体引擎</span><strong>{data?.ffmpeg ? "FFmpeg 可用" : "未检测到"}</strong><em>用于音频解码、镜头动画与 MP4 渲染</em></div></div></div>
    <div className="models-layout"><section><div className="section-heading compact"><div><span className="eyebrow">REGISTERED MODELS</span><h2>模型与适配器</h2></div><span className="section-hint">{models.data?.length ?? 0} 个配置</span></div><div className="model-grid">{models.isLoading && <>{[0, 1].map((item) => <div className="model-card panel skeleton" key={item} />)}</>}{models.data?.map((model) => { const modelType = String(model.model_type ?? "text") as keyof typeof modelIcons; const Icon = modelIcons[modelType] ?? Sparkles; const capabilities = (model.capabilities ?? {}) as Record<string, unknown>; const registered = Boolean(model.registered); const enabled = model.enabled !== false; return <article className="model-card panel" key={String(model.id)}><div className="model-card-head"><span className="model-logo model-0"><Icon size={21} /></span><div><strong>{String(model.name)}</strong><small>{String(model.provider)} · v{String(model.model_version || "未标注")}</small></div><StatusPill status={enabled ? "available" : "disabled"} /></div><p>{String(capabilities.description ?? "统一模型适配器")}</p><div className="model-tags"><span><HardDrive size={12} />{String(model.deployment_type ?? "local") === "local" ? "本地 / 内网" : "云端"}</span><span>{registered ? (model.adapter_type === "comfyui" ? "ComfyUI 工作流" : model.adapter_type === "modelscope" ? "魔塔 API-Inference" : model.adapter_type === "nunchux" ? "Nunchux Optimized" : "OpenAI 兼容") : "内置"}</span><span>{modelType === "image" ? "图像" : modelType === "video" ? "视频" : "文本"}</span></div><dl className="model-props"><div><dt>支持任务</dt><dd>{Array.isArray(capabilities.supported_tasks) ? capabilities.supported_tasks.join(" / ") : "—"}</dd></div><div><dt>反向提示词</dt><dd>{capabilities.supports_negative_prompt ? (model.adapter_type === "comfyui" ? "工作流支持" : "支持") : "未声明"}</dd></div><div><dt>凭证</dt><dd>{registered ? (model.credential_configured ? "环境变量已配置" : "无需凭证 / 未配置") : "不上传凭证"}</dd></div><div><dt>加载状态</dt><dd>{model.loaded ? "已就绪" : "未加载"}</dd></div><div><dt>质量档位</dt><dd>{String(model.quality_tier ?? "draft")}</dd></div><div><dt>单次估价</dt><dd>{model.estimated_cost_usd == null ? "未登记" : "$" + Number(model.estimated_cost_usd).toFixed(2)}</dd></div><div><dt>显存要求</dt><dd>{Number(model.min_vram_gb ?? 0) === 0 ? "无硬性要求" : Number(model.min_vram_gb) + " GB"}</dd></div><div><dt>许可证</dt><dd>{String(model.license_name || "未标注")}</dd></div></dl><div className="model-card-foot"><span><ShieldCheck size={13} />{registered ? "密钥不进入项目数据库" : "离线程序化适配器"}</span><div className="inline-edit-row">{registered && <>{!model.loaded && <button className="btn btn-primary btn-small" onClick={() => load.mutate(String(model.id))} disabled={load.isPending || !enabled}>{load.isPending ? "加载中…" : "加载"}</button>}{Boolean(model.loaded) && <button className="btn btn-ghost btn-small" onClick={() => unload.mutate(String(model.id))} disabled={unload.isPending}>{unload.isPending ? "卸载中…" : "卸载"}</button>}<button className="btn btn-ghost btn-small" onClick={() => setEditingRouting(model)}><Gauge size={13} />路由</button><button className="btn btn-secondary btn-small" onClick={() => test.mutate(model)} disabled={test.isPending}>{test.isPending ? "测试中…" : "测试连接"}</button><button className="btn btn-ghost btn-small" onClick={() => toggle.mutate(model)} disabled={toggle.isPending}>{enabled ? "停用" : "启用"}</button><button className="btn btn-ghost btn-small" onClick={() => { if (window.confirm("移除模型配置 " + String(model.name) + "？")) remove.mutate(String(model.id)); }} disabled={remove.isPending}><Trash2 size={13} /></button></>}{!registered && <span className="settings-badge"><Check size={12} />内置只读</span>}</div></div></article>; })}</div></section>
      <aside className="routing-panel panel"><span className="eyebrow">ADAPTER CONTRACT</span><h2>可插拔生成与自动路由接口</h2><p>文本模型使用 OpenAI 兼容或魔塔流式协议；魔塔 AIGC 与 Nunchux Optimized 提供云端图像/视频生成，ComfyUI 执行自备工作流。各适配器统一声明能力、校验输入并返回可追溯产物，业务层不保存供应商请求细节。任务可按质量档位与单任务费用上限自动选模，优先本地并保留选择理由。</p><div className="routing-steps"><div><i>1</i><span><strong>显式能力</strong><small>任务类型、输入输出、参考图、反向提示词与种子均由适配器声明</small></span><Check size={13} /></div><div><i>2</i><span><strong>环境变量凭证</strong><small>配置只保存变量名，真实密钥不进入数据库或项目</small></span><Check size={13} /></div><div><i>3</i><span><strong>受控输出</strong><small>产物下载后重新解码或经 FFprobe 校验，拒绝未知格式与越界路径</small></span><Check size={13} /></div><div><i>4</i><span><strong>可追溯来源</strong><small>每次生成保留实际模型、提示词、实际尺寸、种子与请求标识</small></span><Check size={13} /></div></div><div className="routing-note"><Cloud size={17} /><div><strong>外部模型必须显式加载</strong><p>加载前会检查连接。图像与视频任务只能选择已加载模型或由路由选择已加载候选；外部服务失败、超时或返回无效文件时任务失败，不会静默切换到本地程序化引擎。</p></div></div><div className="adapter-contract"><Database size={16} /><div><strong>统一适配器协议</strong><code>capabilities · validate · submit · status · cancel · result</code></div></div></aside></div>
    {registering && <ModelRegisterDialog onClose={() => setRegistering(false)} onSave={async (input) => { await api.system.modelRegister(input); await models.refetch(); setRegistering(false); setMessage("外部模型已注册到本地模型注册表"); }} />}
    {editingRouting && <ModelRoutingDialog model={editingRouting} onClose={() => setEditingRouting(null)} onSave={async (patch) => { await api.system.modelUpdate(String(editingRouting.id), patch); await models.refetch(); setEditingRouting(null); setMessage("模型路由元数据已更新；已加载连接无需重新加载"); }} />}
  </div>;
}

function ModelRegisterDialog({ onClose, onSave }: { onClose: () => void; onSave: (input: Record<string, unknown>) => Promise<void> }) {
  const [preset, setPreset] = useState<"custom" | "modelscope" | "nunchux">("custom");
  const [name, setName] = useState("");
  const [provider, setProvider] = useState("");
  const [modelType, setModelType] = useState<"text" | "image" | "video">("text");
  const [endpoint, setEndpoint] = useState("");
  const [modelName, setModelName] = useState("");
  const [version, setVersion] = useState("");
  const [credentialEnv, setCredentialEnv] = useState("");
  const [deployment, setDeployment] = useState<"local" | "cloud">("local");
  const [workflow, setWorkflow] = useState("");
  const [generationMode, setGenerationMode] = useState<"text_to_video" | "image_to_video">("text_to_video");
  const [qualityTier, setQualityTier] = useState("standard");
  const [estimatedCost, setEstimatedCost] = useState("");
  const [expectedLatency, setExpectedLatency] = useState("0");
  const [minVram, setMinVram] = useState("0");
  const [licenseName, setLicenseName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const modelScope = preset === "modelscope";
  const nunchux = preset === "nunchux";
  const comfy = !modelScope && !nunchux && modelType !== "text";

  function selectPreset(next: "custom" | "modelscope" | "nunchux") {
    setPreset(next);
    setError(null);
    if (next === "nunchux") {
      setProvider("Nunchux AI");
      setModelType("image");
      setEndpoint(nunchuxDefaults.image.endpoint);
      setModelName(nunchuxDefaults.image.modelName);
      setCredentialEnv("NUNCHUX_API_KEY");
      setDeployment("cloud");
      setVersion("");
      setWorkflow("");
      setGenerationMode("text_to_video");
      return;
    }
    if (next === "modelscope") {
      setProvider("ModelScope 魔塔");
      setModelType("text");
      setEndpoint(modelScopeDefaults.text.endpoint);
      setModelName(modelScopeDefaults.text.modelName);
      setCredentialEnv("MODELSCOPE_API_KEY");
      setDeployment("cloud");
      setVersion("");
      setWorkflow("");
      return;
    }
    setProvider(""); setModelType("text"); setEndpoint(""); setModelName("");
    setCredentialEnv(""); setDeployment("local"); setVersion(""); setWorkflow("");
  }

  function selectModelType(next: "text" | "image" | "video") {
    if (nunchux) {
      if (next === "text") return;
      const previousDefault = nunchuxDefaults[modelType === "text" ? "image" : modelType].modelName;
      setModelType(next);
      if (!modelName.trim() || modelName === previousDefault) setModelName(nunchuxDefaults[next].modelName);
      return;
    }
    if (!modelScope) {
      setModelType(next);
      return;
    }
    const previousDefault = modelScopeDefaults[modelType].modelName;
    setModelType(next);
    setEndpoint(modelScopeDefaults[next].endpoint);
    if (!modelName.trim() || modelName === previousDefault) setModelName(modelScopeDefaults[next].modelName);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !provider.trim() || !endpoint.trim() || !modelName.trim()) {
      setError("名称、供应商、基础地址和模型/工作流名不能为空");
      return;
    }
    if (modelScope && credentialEnv !== "MODELSCOPE_API_KEY") {
      setError("魔塔预设只读取 MODELSCOPE_API_KEY 环境变量");
      return;
    }
    if (nunchux && credentialEnv !== "NUNCHUX_API_KEY") {
      setError("Nunchux 预设只读取 NUNCHUX_API_KEY 环境变量");
      return;
    }
    if (credentialEnv && !/^[A-Z_][A-Z0-9_]*$/.test(credentialEnv)) {
      setError("凭证只能填写环境变量名，例如 MODELSCOPE_API_KEY 或 NUNCHUX_API_KEY");
      return;
    }
    const costValue = estimatedCost.trim() === "" ? null : Number(estimatedCost);
    const latencyValue = Number(expectedLatency);
    const vramValue = Number(minVram);
    if ((costValue !== null && (!Number.isFinite(costValue) || costValue < 0 || costValue > 1000)) || !Number.isFinite(latencyValue) || latencyValue < 0 || latencyValue > 86400 || !Number.isFinite(vramValue) || vramValue < 0 || vramValue > 512 || licenseName.length > 120) {
      setError("请填写有效费用，并检查延迟、显存或许可证元数据");
      return;
    }
    let workflowJson: Record<string, unknown> | null = null;
    if (comfy && workflow.trim()) {
      try {
        const parsed: unknown = JSON.parse(workflow);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        workflowJson = parsed as Record<string, unknown>;
      } catch {
        setError("工作流必须是有效的 ComfyUI API 格式 JSON 对象");
        return;
      }
    }
    if (comfy && modelType === "video" && !workflowJson) {
      setError("视频模型必须提供包含节点 class_type 与 inputs 的 ComfyUI 工作流");
      return;
    }
    const adapterType = comfy ? "comfyui" : nunchux ? "nunchux" : modelScope ? "modelscope" : "openai_compatible";
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(), provider: provider.trim(), model_type: modelType, adapter_type: adapterType,
        model_version: version.trim(), deployment_type: deployment, endpoint: endpoint.trim(), model_name: modelName.trim(),
        credential_env: credentialEnv.trim() || null, enabled: true, workflow_json: workflowJson, quality_tier: qualityTier,
        estimated_cost_usd: costValue, expected_latency_seconds: latencyValue, min_vram_gb: vramValue, license_name: licenseName.trim(),
        generation_mode: (modelScope || nunchux) && modelType === "video" ? generationMode : null,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "注册失败");
      setSaving(false);
    }
  }

  const heading = comfy ? "注册 ComfyUI 图像 / 视频模型" : nunchux ? modelType === "image" ? "接入 Nunchux Optimized 文生图模型" : "接入 Nunchux Optimized LTX 视频模型" : modelScope ? modelType === "text" ? "接入魔塔 API-Inference 文本模型" : modelType === "image" ? "接入魔塔 AIGC 文生图模型" : "接入魔塔 AIGC 视频模型" : "注册 OpenAI 兼容文本模型";
  const description = comfy
    ? "地址填写 ComfyUI 根地址。图像模型可留空工作流以使用标准 Checkpoint 工作流；视频模型需粘贴 API 格式工作流，并可嵌入白名单占位符。"
    : nunchux
      ? "Nunchux 使用同一个 API Key 访问文生图和 LTX 视频。这里登记 Optimized 模型 ID，同步响应中的输出会下载到项目目录并重新校验；图生视频只支持读取项目内 PNG/JPEG 关键帧的 LTX。"
      : modelScope
      ? modelType === "text"
        ? "使用魔塔的 OpenAI 兼容 Chat Completions 流式接口。推理内容会被忽略，只把最终回答交给受控的结构化校验；凭证只从环境变量读取。"
        : "使用魔塔 AIGC 异步任务接口：提交后携带任务类型轮询状态，再下载并重新校验产物。模型 ID 必须填写魔塔当前实际支持该能力的模型。"
      : "基础地址应包含 API 版本前缀。凭证字段只保存环境变量名，后端不会返回或写入真实密钥。";

  return <div className="modal-backdrop"><form className="modal-card story-edit-dialog" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose}><X size={18} /></button><span className="eyebrow">REGISTER EXTERNAL MODEL</span><h2>{heading}</h2><p>{description}</p>
    <label className="field"><span>服务预设</span><select aria-label="服务预设" value={preset} onChange={(event) => selectPreset(event.target.value as typeof preset)}><option value="custom">自定义 OpenAI 兼容 / ComfyUI</option><option value="modelscope">ModelScope 魔塔 · API-Inference</option><option value="nunchux">Nunchux AI · Optimized</option></select>{(modelScope || nunchux) && <small>先在启动桌面服务的环境中设置 {nunchux ? "NUNCHUX_API_KEY" : "MODELSCOPE_API_KEY"}。这里只登记变量名，不接收或保存令牌。</small>}</label>
    <label className="field"><span>显示名称</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder={nunchux ? modelType === "image" ? "例如：Nunchux FLUX 关键帧引擎" : "例如：Nunchux LTX 文生视频" : modelScope ? modelType === "text" ? "例如：魔塔 Hy4.1 Flash 故事引擎" : modelType === "image" ? "例如：魔塔 Qwen-Image 关键帧引擎" : "例如：魔塔 MiniMax 视频引擎" : comfy ? "例如：本地 ComfyUI 图像工作流" : "例如：团队文本模型"} /></label>
    <div className="dialog-row"><label className="field"><span>模型类型</span><select value={modelType} onChange={(event) => selectModelType(event.target.value as typeof modelType)}><option value="text" disabled={nunchux}>文本</option><option value="image">图像</option><option value="video">视频</option></select></label><label className="field"><span>部署类型</span><select disabled={modelScope || nunchux} value={deployment} onChange={(event) => setDeployment(event.target.value as typeof deployment)}><option value="local">本地 / 内网</option><option value="cloud">云端</option></select></label></div>
    {(modelScope || nunchux) && modelType === "video" && <label className="field"><span>视频生成模式</span><select aria-label="视频生成模式" value={generationMode} onChange={(event) => setGenerationMode(event.target.value as typeof generationMode)}><option value="text_to_video">文生视频 · 只发送文本</option><option value="image_to_video">图生视频 · {nunchux ? "编码项目内 PNG/JPEG 关键帧" : "编码当前主关键帧"}</option></select><small>{nunchux ? "LTX 2.5/2.3 两种模式都支持；每份注册记录只绑定一个模式，以便任务溯源和路由。" : "魔塔视频模型通常只支持其中一种模式；必须与模型页面声明的能力一致。"}</small></label>}
    <div className="dialog-row"><label className="field"><span>质量档位</span><select aria-label="模型质量档位" value={qualityTier} onChange={(event) => setQualityTier(event.target.value)}><option value="draft">草稿 · 快速低成本</option><option value="standard">标准 · 默认质量</option><option value="cinematic">电影级 · 高质量</option></select></label><label className="field"><span>单任务估价（USD）</span><input aria-label="单任务估价" type="number" min="0" max="1000" step="0.01" value={estimatedCost} placeholder={modelScope ? "未登记请留空；魔粒不等于美元" : "0 表示免费；付费模型必须填写"} onChange={(event) => setEstimatedCost(event.target.value)} /></label></div>
    <div className="dialog-row"><label className="field"><span>预计延迟（秒）</span><input aria-label="预计延迟" type="number" min="0" max="86400" step="1" value={expectedLatency} onChange={(event) => setExpectedLatency(event.target.value)} /></label><label className="field"><span>最低显存（GB）</span><input aria-label="最低显存" type="number" min="0" max="512" step="0.5" value={minVram} onChange={(event) => setMinVram(event.target.value)} /></label></div>
    <label className="field"><span>许可证（可选）</span><input value={licenseName} maxLength={120} onChange={(event) => setLicenseName(event.target.value)} placeholder="例如：模型权重许可证或平台服务条款" /></label>
    <label className="field"><span>API 基础地址</span><input readOnly={modelScope || nunchux} value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder={comfy ? "http://127.0.0.1:8188" : "https://host.example/v1"} /></label>
    <div className="dialog-row"><label className="field"><span>供应商</span><input readOnly={modelScope || nunchux} value={provider} onChange={(event) => setProvider(event.target.value)} placeholder={comfy ? "ComfyUI" : "OpenAI 兼容网关"} /></label><label className="field"><span>模型版本（可选）</span><input value={version} onChange={(event) => setVersion(event.target.value)} /></label></div>
    <label className="field"><span>{comfy ? "模型 / 工作流标识" : "远端模型名"}</span><input value={modelName} onChange={(event) => setModelName(event.target.value)} placeholder={nunchux ? nunchuxDefaults[modelType === "text" ? "image" : modelType].modelName : modelScope ? modelScopeDefaults[modelType].modelName : comfy ? "sdxl.safetensors 或 my-video-workflow" : "chat-model-name"} /><small>{nunchux ? "图像可填文档列出的 nunchux-* 文生图 ID；视频当前只接受 nunchux-ltx-2.5-video 或 nunchux-ltx-2.3-video。" : modelScope && "模型 ID 必须以魔塔 API-Inference 当前实际支持该模型为准。"}</small></label>
    <label className="field"><span>凭证环境变量名（可选）</span><input readOnly={modelScope || nunchux} value={credentialEnv} onChange={(event) => setCredentialEnv(event.target.value.toUpperCase())} placeholder={nunchux ? "NUNCHUX_API_KEY" : modelScope ? "MODELSCOPE_API_KEY" : "COMFYUI_TOKEN"} /><small>{modelScope || nunchux ? "密钥不会发送到页面；启动服务前在环境中设置该变量。" : "不要在这里填写真实 API Key"}</small></label>
    {comfy && <label className="field"><span>ComfyUI API 工作流 JSON {modelType === "image" ? "（可留空使用默认）" : "（视频必填）"}</span><textarea rows={8} value={workflow} onChange={(event) => setWorkflow(event.target.value)} placeholder={'{\n  "1": { "class_type": "...", "inputs": { "text": "{{prompt}}" } }\n}'} /><small>可用占位符：prompt、negative_prompt、seed、width、height、checkpoint、source_image、duration、fps。未知占位符会被拒绝。</small></label>}
    {modelScope && modelType === "text" && <div className="routing-note"><Cloud size={17} /><div><strong>流式推理与最终回答分离</strong><p>适配器发送 stream=true 并聚合 delta.content；delta.reasoning_content 不写入故事、任务结果或日志。免费 API-Inference 可能限流或调整可用模型，模型 ID 需填写当前可调用的魔塔 ID。</p></div></div>}
    {modelScope && modelType !== "text" && <div className="routing-note"><Cloud size={17} /><div><strong>异步 AIGC 任务</strong><p>{modelType === "image" ? "提交 /v1/images/generations 后轮询 image_generation 任务，下载图像并重新解码校验。" : generationMode === "image_to_video" ? "提交图生视频任务时只把项目内当前关键帧编码为 data URL；不会上传本地路径或访问项目外的文件。" : "文生视频任务不携带关键帧，只发送提示词、画幅、时长和支持的生成参数。"} 公网输出地址与预期大小会受校验，下载产物不会携带魔塔 Bearer 凭证。</p></div></div>}
    {nunchux && <div className="routing-note"><Cloud size={17} /><div><strong>同步生成与费用边界</strong><p>{modelType === "image" ? "调用 /v1/images/generations，响应只给出短期产物地址；桌面服务立即下载并经 Pillow 重新解码，不会把不可读文件登记为素材。不同模型的 tier、尺寸和反向提示词能力会按官方文档声明。" : "LTX 支持 1–15 秒、1280×720 或 1920×1080、固定 24 FPS。文生视频调用 /v1/video/generations；图生视频调用 /v1/video/animations，并只把项目内 PNG/JPEG 编码为 data URL。"} 同步请求若被取消，平台没有可确认停止的接口，任务会明确返回 TASK_CANCEL_FAILED，远端可能继续完成并计费。平台 credits 不等同于美元；费用上限仍需登记单任务估价后才可证明合规。</p></div></div>}
    {error && <div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={saving}>{saving ? "正在注册…" : "注册模型"}</button></div>
  </form></div>;
}
function ModelRoutingDialog({ model, onClose, onSave }: { model: Record<string, unknown>; onClose: () => void; onSave: (patch: Record<string, unknown>) => Promise<void> }) {
  const [qualityTier, setQualityTier] = useState(String(model.quality_tier ?? "standard"));
  const [estimatedCost, setEstimatedCost] = useState(model.estimated_cost_usd == null ? "" : String(model.estimated_cost_usd));
  const [expectedLatency, setExpectedLatency] = useState(String(model.expected_latency_seconds ?? 0));
  const [minVram, setMinVram] = useState(String(model.min_vram_gb ?? 0));
  const [licenseName, setLicenseName] = useState(String(model.license_name ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const costValue = estimatedCost.trim() === "" ? undefined : Number(estimatedCost);
    const latencyValue = Number(expectedLatency);
    const vramValue = Number(minVram);
    if ((costValue !== undefined && (!Number.isFinite(costValue) || costValue < 0 || costValue > 1000)) || !Number.isFinite(latencyValue) || latencyValue < 0 || latencyValue > 86400 || !Number.isFinite(vramValue) || vramValue < 0 || vramValue > 512 || licenseName.length > 120) {
      setError("请填写有效估价，并检查延迟、显存或许可证元数据");
      return;
    }
    setSaving(true); setError(null);
    try {
      await onSave({ quality_tier: qualityTier, expected_latency_seconds: latencyValue, min_vram_gb: vramValue, license_name: licenseName.trim(), ...(costValue === undefined ? {} : { estimated_cost_usd: costValue }) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新路由元数据失败");
      setSaving(false);
    }
  }
  return <div className="modal-backdrop"><form className="modal-card story-edit-dialog" onSubmit={submit}><button type="button" className="modal-close" onClick={onClose}><X size={18} /></button><span className="eyebrow">MODEL ROUTING PROFILE</span><h2>编辑路由元数据 · {String(model.name)}</h2><p>修改只影响后续自动路由，不会重载已建立连接。未登记估价不能绕过费用上限；留空会保留当前估价状态。</p><div className="dialog-row"><label className="field"><span>质量档位</span><select aria-label="编辑质量档位" value={qualityTier} onChange={(event) => setQualityTier(event.target.value)}><option value="draft">草稿 · 快速低成本</option><option value="standard">标准 · 默认质量</option><option value="cinematic">电影级 · 高质量</option></select></label><label className="field"><span>单任务估价（USD）</span><input aria-label="编辑单任务估价" type="number" min="0" max="1000" step="0.01" value={estimatedCost} onChange={(event) => setEstimatedCost(event.target.value)} placeholder="留空保留当前估价状态" /></label></div><div className="dialog-row"><label className="field"><span>预计延迟（秒）</span><input aria-label="编辑预计延迟" type="number" min="0" max="86400" step="1" value={expectedLatency} onChange={(event) => setExpectedLatency(event.target.value)} /></label><label className="field"><span>最低显存（GB）</span><input aria-label="编辑最低显存" type="number" min="0" max="512" step="0.5" value={minVram} onChange={(event) => setMinVram(event.target.value)} /></label></div><label className="field"><span>许可证（可选）</span><input aria-label="编辑许可证" value={licenseName} maxLength={120} onChange={(event) => setLicenseName(event.target.value)} /></label>{error && <div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={saving}>{saving ? "正在保存…" : "保存路由元数据"}</button></div></form></div>;
}
