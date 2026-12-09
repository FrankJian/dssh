import type {DatabaseEngineInfo} from "../models/database.ts";
/** Synthetic, typed ABI golden. Runtime availability comes from the backend. */
export const databaseCapabilitiesFixture = [
  {
    "capabilities": {
      "engine": "postgres",
      "available": true,
      "supportsSsh": true,
      "supportsCancel": true,
      "supportsReadOnly": true,
      "supportsKeysetPaging": true,
      "supportsExplain": true,
      "supportsExplainAnalyze": true,
      "unavailableReason": null
    },
    "minimumVersion": null,
    "serverVersion": null,
    "cancellation": "available",
    "limitations": [
      "只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。"
    ]
  },
  {
    "capabilities": {
      "engine": "mysql",
      "available": true,
      "supportsSsh": true,
      "supportsCancel": true,
      "supportsReadOnly": true,
      "supportsKeysetPaging": true,
      "supportsExplain": true,
      "supportsExplainAnalyze": true,
      "unavailableReason": null
    },
    "minimumVersion": "8.0+",
    "serverVersion": null,
    "cancellation": "unchecked",
    "limitations": [
      "只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。",
      "取消需要读取本会话连接属性的权限；无法确认时隔离会话并报告结果未知。",
      "DDL 可自动提交，非事务表的修改可能无法回滚。",
      "取消权限在连接时检测；后续取消仍重新核对身份与权限。"
    ]
  },
  {
    "capabilities": {
      "engine": "mariadb",
      "available": true,
      "supportsSsh": true,
      "supportsCancel": true,
      "supportsReadOnly": true,
      "supportsKeysetPaging": true,
      "supportsExplain": true,
      "supportsExplainAnalyze": true,
      "unavailableReason": null
    },
    "minimumVersion": "10.6+",
    "serverVersion": null,
    "cancellation": "unchecked",
    "limitations": [
      "只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。",
      "取消需要读取本会话连接属性的权限；无法确认时隔离会话并报告结果未知。",
      "DDL 可自动提交，非事务表的修改可能无法回滚。",
      "取消权限在连接时检测；后续取消仍重新核对身份与权限。"
    ]
  },
  {
    "capabilities": {
      "engine": "sqlite",
      "available": true,
      "supportsSsh": false,
      "supportsCancel": true,
      "supportsReadOnly": true,
      "supportsKeysetPaging": true,
      "supportsExplain": true,
      "supportsExplainAnalyze": false,
      "unavailableReason": null
    },
    "minimumVersion": null,
    "serverVersion": null,
    "cancellation": "available",
    "limitations": [
      "只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。",
      "仅打开已存在的普通 SQLite 文件，不支持 SQLCipher 密码。",
      "文件权限、锁竞争或不可中断的系统调用可能限制写入和取消。"
    ]
  },
  {
    "capabilities": {
      "engine": "future-engine",
      "available": false,
      "supportsSsh": false,
      "supportsCancel": false,
      "supportsReadOnly": false,
      "supportsKeysetPaging": true,
      "supportsExplain": false,
      "supportsExplainAnalyze": false,
      "unavailableReason": "此版本不支持该数据库引擎，原配置保留。"
    },
    "minimumVersion": null,
    "serverVersion": null,
    "cancellation": "unavailable",
    "limitations": []
  },
  {
    "capabilities": {
      "engine": "mysql",
      "available": true,
      "supportsSsh": true,
      "supportsCancel": false,
      "supportsReadOnly": true,
      "supportsKeysetPaging": true,
      "supportsExplain": true,
      "supportsExplainAnalyze": true,
      "unavailableReason": null
    },
    "minimumVersion": "8.0+",
    "serverVersion": "8.4.synthetic",
    "cancellation": "permissionRequired",
    "limitations": [
      "只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。",
      "取消需要读取本会话连接属性的权限；无法确认时隔离会话并报告结果未知。",
      "DDL 可自动提交，非事务表的修改可能无法回滚。",
      "取消权限在连接时检测；后续取消仍重新核对身份与权限。"
    ]
  }
] satisfies DatabaseEngineInfo[];
