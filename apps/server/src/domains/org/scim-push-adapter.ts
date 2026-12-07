import { CheesesError } from "@cheeses/shared";
import type {
  NormalizedDepartmentInput,
  NormalizedOrgBatch,
  NormalizedOrgUserInput,
} from "./types.js";

const ENTERPRISE_USER_URN = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
const GROUP_URN = "urn:ietf:params:scim:schemas:core:2.0:Group";

function extractPrimaryValue(arr: unknown): string {
  if (!Array.isArray(arr) || arr.length === 0) return "";
  const primary = arr.find(
    (item) =>
      item && typeof item === "object" && (item as Record<string, unknown>).primary === true,
  );
  const target = (primary ?? arr[0]) as Record<string, unknown> | undefined;
  return typeof target?.value === "string" ? target.value.trim() : "";
}

function isGroupResource(res: Record<string, unknown>): boolean {
  const schemas = Array.isArray(res.schemas) ? res.schemas.map(String) : [];
  if (schemas.some((s) => s === GROUP_URN)) return true;
  return typeof res.displayName === "string" && !res.userName && !res.emails;
}

function parseScimUser(res: Record<string, unknown>): NormalizedOrgUserInput {
  const nameObj =
    res.name && typeof res.name === "object" ? (res.name as Record<string, unknown>) : undefined;
  const formattedName =
    typeof nameObj?.formatted === "string"
      ? nameObj.formatted.trim()
      : [nameObj?.familyName, nameObj?.givenName]
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .join("");
  const displayName =
    typeof res.displayName === "string" && res.displayName.trim().length > 0
      ? res.displayName.trim()
      : formattedName || (typeof res.userName === "string" ? res.userName.trim() : "");

  if (!displayName) {
    throw new CheesesError(422, "VALIDATION_ERROR", "SCIM 用户资源缺少 displayName 或 name。");
  }

  const enterprise =
    res[ENTERPRISE_USER_URN] && typeof res[ENTERPRISE_USER_URN] === "object"
      ? (res[ENTERPRISE_USER_URN] as Record<string, unknown>)
      : undefined;

  const externalRef =
    typeof res.externalId === "string" && res.externalId.trim().length > 0
      ? res.externalId.trim()
      : typeof res.id === "string" && res.id.trim().length > 0
        ? res.id.trim()
        : null;

  const aliases: string[] = [];
  if (typeof res.nickName === "string" && res.nickName.trim().length > 0) {
    aliases.push(res.nickName.trim());
  }

  const departmentName =
    typeof enterprise?.department === "string" && enterprise.department.trim().length > 0
      ? enterprise.department.trim()
      : null;

  return {
    external_ref: externalRef,
    employee_code:
      typeof enterprise?.employeeNumber === "string" ? enterprise.employeeNumber.trim() : "",
    name: displayName,
    aliases,
    department_name: departmentName,
    role_title: typeof res.title === "string" ? res.title.trim() : "",
    email: extractPrimaryValue(res.emails),
    phone: extractPrimaryValue(res.phoneNumbers),
    status: res.active === false ? "disabled" : "active",
  };
}

function parseScimGroup(res: Record<string, unknown>): NormalizedDepartmentInput {
  const name = typeof res.displayName === "string" ? res.displayName.trim() : "";
  if (!name) {
    throw new CheesesError(422, "VALIDATION_ERROR", "SCIM 部门资源缺少 displayName。");
  }
  const externalRef =
    typeof res.externalId === "string" && res.externalId.trim().length > 0
      ? res.externalId.trim()
      : typeof res.id === "string" && res.id.trim().length > 0
        ? res.id.trim()
        : null;
  return {
    external_ref: externalRef,
    name,
  };
}

export function parseScimOrgPayload(payload: unknown): NormalizedOrgBatch {
  let parsed: unknown = payload;
  if (typeof payload === "string") {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new CheesesError(422, "VALIDATION_ERROR", "SCIM 推送载荷不是合法 JSON。");
    }
  }

  let resources: unknown[] = [];
  if (Array.isArray(parsed)) {
    resources = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.Resources)) {
      resources = obj.Resources;
    } else {
      resources = [obj];
    }
  } else {
    throw new CheesesError(422, "VALIDATION_ERROR", "SCIM 推送载荷格式无效。");
  }

  const departments: NormalizedDepartmentInput[] = [];
  const users: NormalizedOrgUserInput[] = [];
  const deptNames = new Set<string>();

  for (const item of resources) {
    if (!item || typeof item !== "object") {
      throw new CheesesError(422, "VALIDATION_ERROR", "SCIM 资源条目必须是对象。");
    }
    const rec = item as Record<string, unknown>;
    if (isGroupResource(rec)) {
      const dept = parseScimGroup(rec);
      departments.push(dept);
      deptNames.add(dept.name);
    } else {
      const user = parseScimUser(rec);
      users.push(user);
      if (user.department_name && !deptNames.has(user.department_name)) {
        departments.push({ external_ref: null, name: user.department_name });
        deptNames.add(user.department_name);
      }
    }
  }

  return {
    source: "scim",
    departments,
    users,
  };
}
