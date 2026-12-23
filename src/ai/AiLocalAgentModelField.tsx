import { useEffect, useState } from "react";
import type { AiLocalAgentConfig, AiLocalAgentModel } from "../models/ai";
import { SelectMenu } from "../ui/SelectMenu";
import { listLocalAgentModels } from "./localAgents";

const CUSTOM = "__custom__";

export function AiLocalAgentModelField({ config, value, onChange, disabled = false }: {
  config: AiLocalAgentConfig; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [models, setModels] = useState<AiLocalAgentModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const { engine, profile } = config;
  useEffect(() => {
    setModels([]); setError("");
    if (engine !== "dsh") return;
    let active = true;
    setLoading(true);
    void listLocalAgentModels({ engine, profile, model: "", executable: "", nodeExecutable: "" })
      .then((result) => { if (active) setModels(result); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "无法读取模型列表，仍可手动填写。"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [engine, profile]);
  const known = !value || models.some((model) => model.value === value);
  const custom = manual || !known;
  return <div className="field">
    <span>模型</span>
    {engine === "dsh" && <SelectMenu ariaLabel="Harness 模型" searchable searchPlaceholder="搜索服务商或模型…"
      disabled={disabled || loading} value={custom ? CUSTOM : value}
      options={[{ value: "", label: loading ? "正在读取模型…" : "沿用 Agent 配置" }, ...models, { value: CUSTOM, label: "手动填写…" }]}
      onChange={(next) => { setManual(next === CUSTOM); if (next !== CUSTOM) onChange(next); }} />}
    {(engine !== "dsh" || custom) && <input aria-label={engine === "dsh" ? "模型（provider/model）" : "模型"}
      value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}
      placeholder={engine === "dsh" ? "provider/model" : "沿用 Agent 配置"} />}
    {error && <p className="ai-provider__error" role="alert">{error}</p>}
  </div>;
}
