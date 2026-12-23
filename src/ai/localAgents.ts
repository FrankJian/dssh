import type { AiLocalAgentChoice, AiLocalAgentConfig, AiLocalAgentInstallation, AiLocalAgentSelection } from "../models/ai";
import { invokeCommand } from "../services/tauri";

export const listLocalAgents = () => invokeCommand<AiLocalAgentInstallation[]>("ai_local_agents");
export const listLocalAgentModels = (config: AiLocalAgentConfig) =>
  invokeCommand<import("../models/ai").AiLocalAgentModel[]>("ai_local_agent_models", { config });
export const saveLocalAgent = (config: AiLocalAgentConfig) => invokeCommand<AiLocalAgentInstallation>("ai_save_local_agent", { config });
export const selectLocalAgent = (conversationId: string, selection: AiLocalAgentChoice | null, transferHistory = false, newSession = false) =>
  invokeCommand<AiLocalAgentSelection | null>("ai_select_local_agent", { conversationId, selection, transferHistory, newSession });
