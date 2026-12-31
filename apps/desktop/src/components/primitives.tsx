import type { CSSProperties, ReactNode } from "react";
import { Check, CircleAlert, LoaderCircle, LockKeyhole, Sparkles } from "lucide-react";

export function StatusPill({ status, label }: { status: string; label?: string }) {
  const good = ["approved", "completed", "generated", "rendered", "healthy", "available"].includes(status);
  const active = ["queued", "running", "draft", "active"].includes(status);
  const bad = ["failed", "unavailable", "archived"].includes(status);
  return <span className={`status-pill ${good ? "is-good" : bad ? "is-bad" : active ? "is-active" : ""}`}><i />{label ?? statusLabel(status)}</span>;
}

export function statusLabel(status: string) {
  return ({ approved: "已确认", completed: "已完成", generated: "已生成", rendered: "已渲染", healthy: "服务在线", available: "可用", queued: "排队中", running: "生成中", draft: "草稿", active: "创作中", edited: "已修改", failed: "失败", unavailable: "不可用", cancelled: "已取消", created: "已创建" } as Record<string, string>)[status] ?? status;
}

export function LockBadge({ locked }: { locked?: boolean }) {
  return locked ? <span className="lock-badge"><LockKeyhole size={11} />已锁定</span> : null;
}

export function ProgressBar({ value, tone = "amber" }: { value: number; tone?: "amber" | "teal" | "coral" }) {
  return <div className={`progress-bar tone-${tone}`}><span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>;
}

export function CircularProgress({ value, size = 44, stroke = 3, children }: { value: number; size?: number; stroke?: number; children?: ReactNode }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  return <div className="circular-progress" style={{ width: size, height: size }}><svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}><circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--line)" strokeWidth={stroke} /><circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--accent)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - Math.max(0, Math.min(100, value)) / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} /></svg>{children && <span>{children}</span>}</div>;
}

export function TaskStateIcon({ status }: { status: string }) {
  if (status === "completed") return <Check size={14} />;
  if (status === "failed" || status === "cancelled") return <CircleAlert size={14} />;
  if (status === "running") return <LoaderCircle size={14} className="spin" />;
  return <Sparkles size={14} />;
}

const artStyles = [
  { sky: "#102b3a", mid: "#0b1824", glow: "#e6a33f", accent: "#de6e4b", mist: "#8bc5d3" },
  { sky: "#1a283b", mid: "#0d1424", glow: "#f2bd65", accent: "#5774a8", mist: "#d8ddd4" },
  { sky: "#132231", mid: "#131926", glow: "#f19158", accent: "#6b9b9a", mist: "#b9d3cc" },
  { sky: "#182235", mid: "#0d131d", glow: "#d9a757", accent: "#bb5a4e", mist: "#a2b6c8" },
  { sky: "#0b2731", mid: "#0c1720", glow: "#efc777", accent: "#538ba1", mist: "#d9e4d7" },
];

export function ConceptArt({ index, title, code, compact = false }: { index: number; title?: string; code?: string; compact?: boolean }) {
  const style = artStyles[index % artStyles.length]!;
  const vars = { "--sky": style.sky, "--mid": style.mid, "--glow": style.glow, "--accent": style.accent, "--mist": style.mist, "--shift": `${(index * 37) % 100}%`, "--tilt": `${(index % 5 - 2) * 3}deg` } as CSSProperties;
  return (
    <div className={`concept-art ${compact ? "is-compact" : ""}`} style={vars} aria-label={title ?? "概念画面"}>
      <svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" role="img">
        <defs>
          <linearGradient id={`sky-${index}`} x1="0" y1="0" x2="0.7" y2="1"><stop stopColor={style.sky} /><stop offset="1" stopColor={style.mid} /></linearGradient>
          <radialGradient id={`sun-${index}`}><stop stopColor={style.glow} stopOpacity="0.95" /><stop offset="0.42" stopColor={style.glow} stopOpacity="0.36" /><stop offset="1" stopColor={style.glow} stopOpacity="0" /></radialGradient>
          <linearGradient id={`floor-${index}`} x1="0" y1="0" x2="0" y2="1"><stop stopColor={style.mid} stopOpacity="0.1" /><stop offset="1" stopColor="#03080e" stopOpacity="0.92" /></linearGradient>
        </defs>
        <rect width="640" height="360" fill={`url(#sky-${index})`} />
        <circle cx={130 + (index * 53) % 390} cy={116 + (index % 3) * 16} r="160" fill={`url(#sun-${index})`} />
        <circle cx={130 + (index * 53) % 390} cy={116 + (index % 3) * 16} r="42" fill={style.glow} opacity="0.86" />
        <path d={`M0 ${224 + index % 4 * 7} Q 130 ${165 - index % 3 * 8} 290 220 T 640 ${198 + index % 5 * 8} V360 H0Z`} fill={style.mid} opacity="0.92" />
        <path d={`M0 ${266 + index % 3 * 6} Q 170 ${214 + index % 4 * 3} 330 256 T 640 ${230 + index % 2 * 8} V360 H0Z`} fill="#06111a" opacity="0.9" />
        <g opacity="0.42" fill="none" stroke={style.mist} strokeWidth="1">
          {Array.from({ length: 8 }, (_, line) => <path key={line} d={`M${-60 + line * 30} ${245 + line * 8} L${270 + line * 52} ${176 + line * 12}`} />)}
          {Array.from({ length: 8 }, (_, line) => <path key={`r-${line}`} d={`M${700 - line * 30} ${245 + line * 8} L${370 - line * 52} ${176 + line * 12}`} />)}
        </g>
        {index % 4 !== 3 && <g transform={`translate(${320 + (index % 5 - 2) * 17} 0)`} fill="#040c13">
          <circle cx="0" cy="208" r="16" />
          <path d="M-18 225 Q0 216 18 225 L29 287 Q12 298 4 287 L2 360 H-8 L-8 290 L-24 282Z" />
          <path d="M-19 231 Q-38 258 -28 279" fill="none" stroke="#040c13" strokeWidth="10" strokeLinecap="round" />
        </g>}
        <rect width="640" height="360" fill={`url(#floor-${index})`} />
        {Array.from({ length: 18 }, (_, star) => <circle key={star} cx={(star * 97 + index * 23) % 620 + 8} cy={(star * 43 + index * 17) % 130 + 15} r={(star % 3) * 0.45 + 0.5} fill={style.mist} opacity={0.2 + (star % 5) * 0.1} />)}
        <rect x="18" y="18" width="2" height="32" fill={style.accent} opacity="0.9" />
        {code && <text x="29" y="34" fill={style.mist} fontFamily="Consolas, monospace" fontSize="11" letterSpacing="2.2" opacity="0.72">{code}</text>}
        {title && !compact && <text x="29" y="327" fill="#f7efe2" fontFamily="Microsoft YaHei UI, sans-serif" fontSize="17" fontWeight="600" letterSpacing="1">{title.slice(0, 16)}</text>}
        <rect x="0" y="0" width="640" height="360" fill="url(#grain)" opacity="0.22" />
      </svg>
    </div>
  );
}

export function Metric({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: string }) {
  return <div className={`metric ${tone ? `tone-${tone}` : ""}`}><span className="metric-label">{label}</span><strong className="metric-value">{value}</strong>{note && <span className="metric-note">{note}</span>}</div>;
}

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description: string; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function formatTime(seconds: number | null | undefined, precise = false) {
  if (seconds == null || !Number.isFinite(seconds)) return "--:--";
  const totalTenths = Math.max(0, Math.round(seconds * 10));
  const minutes = Math.floor(totalTenths / 600);
  const rest = Math.floor((totalTenths % 600) / 10);
  const base = `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return precise ? `${base}.${totalTenths % 10}` : base;
}

export function formatDate(value: string) {
  try { return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); } catch { return value; }
}
