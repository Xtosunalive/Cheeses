import { CheesesError, type OrgUserStatus } from "@cheeses/shared";
import type {
  NormalizedDepartmentInput,
  NormalizedOrgBatch,
  NormalizedOrgUserInput,
} from "./types.js";

const CSV_HEADER_MAP: Record<string, string> = {
  external_ref: "external_ref",
  externalid: "external_ref",
  id: "external_ref",
  employee_code: "employee_code",
  employeecode: "employee_code",
  employeenumber: "employee_code",
  工号: "employee_code",
  name: "name",
  姓名: "name",
  aliases: "aliases",
  alias: "aliases",
  nickname: "aliases",
  花名: "aliases",
  别名: "aliases",
  department: "department",
  department_name: "department",
  dept: "department",
  部门: "department",
  department_ref: "department_ref",
  department_id: "department_id",
  role_title: "role_title",
  title: "role_title",
  role: "role_title",
  职位: "role_title",
  角色: "role_title",
  email: "email",
  邮箱: "email",
  phone: "phone",
  mobile: "phone",
  手机: "phone",
  手机号: "phone",
  status: "status",
  状态: "status",
};

function parseCsvRows(raw: string): string[][] {
  const cleaned = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseAliases(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter((s) => s.length > 0);
  }
  if (typeof raw !== "string") {
    return [];
  }
  return raw
    .split(/[|;、/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseStatus(raw: unknown): OrgUserStatus {
  if (typeof raw === "boolean") {
    return raw ? "active" : "disabled";
  }
  const normalized = String(raw ?? "active")
    .trim()
    .toLowerCase();
  if (
    normalized === "disabled" ||
    normalized === "inactive" ||
    normalized === "false" ||
    normalized === "0" ||
    normalized === "停用" ||
    normalized === "离职"
  ) {
    return "disabled";
  }
  return "active";
}

function normalizeUserRecord(record: Record<string, unknown>): NormalizedOrgUserInput {
  const name = String(record.name ?? "").trim();
  if (!name) {
    throw new CheesesError(422, "VALIDATION_ERROR", "组织人员记录缺少必填的姓名字段。");
  }
  const externalRef =
    record.external_ref !== undefined && String(record.external_ref).trim().length > 0
      ? String(record.external_ref).trim()
      : null;
  const deptName = String(record.department ?? record.department_name ?? "").trim() || null;
  const deptRef = String(record.department_ref ?? "").trim() || null;
  const deptId = String(record.department_id ?? "").trim() || null;

  return {
    external_ref: externalRef,
    employee_code: String(record.employee_code ?? "").trim(),
    name,
    aliases: parseAliases(record.aliases),
    department_external_ref: deptRef,
    department_name: deptName,
    department_id: deptId,
    role_title: String(record.role_title ?? "").trim(),
    email: String(record.email ?? "").trim(),
    phone: String(record.phone ?? "").trim(),
    status: parseStatus(record.status),
  };
}

function normalizeDepartmentRecord(record: Record<string, unknown>): NormalizedDepartmentInput {
  const name = String(record.name ?? "").trim();
  if (!name) {
    throw new CheesesError(422, "VALIDATION_ERROR", "组织部门记录缺少必填的名称字段。");
  }
  return {
    external_ref:
      record.external_ref !== undefined && String(record.external_ref).trim().length > 0
        ? String(record.external_ref).trim()
        : null,
    name,
    parent_external_ref: String(record.parent_external_ref ?? "").trim() || null,
    parent_name: String(record.parent_name ?? "").trim() || null,
    parent_dept_id: String(record.parent_dept_id ?? "").trim() || null,
  };
}

function ensureImplicitDepartments(
  explicitDepts: readonly NormalizedDepartmentInput[],
  users: readonly NormalizedOrgUserInput[],
): NormalizedDepartmentInput[] {
  const result = [...explicitDepts];
  const seenNames = new Set(result.map((d) => d.name));
  const seenRefs = new Set(result.map((d) => d.external_ref).filter(Boolean));
  for (const user of users) {
    if (user.department_external_ref && !seenRefs.has(user.department_external_ref)) {
      result.push({
        external_ref: user.department_external_ref,
        name: user.department_name ?? user.department_external_ref,
      });
      seenRefs.add(user.department_external_ref);
      seenNames.add(user.department_name ?? user.department_external_ref);
      continue;
    }
    if (user.department_name && !seenNames.has(user.department_name)) {
      result.push({
        external_ref: null,
        name: user.department_name,
      });
      seenNames.add(user.department_name);
    }
  }
  return result;
}

export function parseCsvOrgPayload(payload: unknown): NormalizedOrgBatch {
  if (typeof payload !== "string" || payload.trim().length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "CSV 组织导入载荷不能为空字符串。");
  }
  const rows = parseCsvRows(payload);
  if (rows.length < 2) {
    throw new CheesesError(422, "VALIDATION_ERROR", "CSV 至少需要表头行与一条人员数据行。");
  }
  const headers = rows[0]!.map((h) => CSV_HEADER_MAP[h.trim().toLowerCase()] ?? h.trim());
  if (!headers.includes("name")) {
    throw new CheesesError(422, "VALIDATION_ERROR", "CSV 表头缺少 name / 姓名 列。");
  }
  const users: NormalizedOrgUserInput[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const record: Record<string, unknown> = {};
    for (let j = 0; j < headers.length; j += 1) {
      const key = headers[j]!;
      record[key] = cells[j] ?? "";
    }
    users.push(normalizeUserRecord(record));
  }
  return {
    source: "csv",
    departments: ensureImplicitDepartments([], users),
    users,
  };
}

export function parseJsonOrgPayload(payload: unknown): NormalizedOrgBatch {
  let parsed: unknown = payload;
  if (typeof payload === "string") {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new CheesesError(422, "VALIDATION_ERROR", "JSON 组织导入载荷不是合法 JSON。");
    }
  }
  if (Array.isArray(parsed)) {
    const users = parsed.map((item) => {
      if (!item || typeof item !== "object") {
        throw new CheesesError(422, "VALIDATION_ERROR", "JSON 人员数组元素必须是对象。");
      }
      return normalizeUserRecord(item as Record<string, unknown>);
    });
    return {
      source: "json_push",
      departments: ensureImplicitDepartments([], users),
      users,
    };
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const rawDepts = Array.isArray(obj.departments) ? obj.departments : [];
    const rawUsers = Array.isArray(obj.users) ? obj.users : [];
    const depts = rawDepts.map((item) => {
      if (!item || typeof item !== "object") {
        throw new CheesesError(422, "VALIDATION_ERROR", "部门元素必须是对象。");
      }
      return normalizeDepartmentRecord(item as Record<string, unknown>);
    });
    const users = rawUsers.map((item) => {
      if (!item || typeof item !== "object") {
        throw new CheesesError(422, "VALIDATION_ERROR", "人员元素必须是对象。");
      }
      return normalizeUserRecord(item as Record<string, unknown>);
    });
    return {
      source: "json_push",
      departments: ensureImplicitDepartments(depts, users),
      users,
    };
  }
  throw new CheesesError(422, "VALIDATION_ERROR", "JSON 组织导入载荷格式不受支持。");
}
