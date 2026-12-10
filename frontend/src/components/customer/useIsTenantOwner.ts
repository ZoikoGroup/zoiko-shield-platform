"use client";

import { useEffect, useState } from "react";
import { asList, backend } from "@/lib/backend";
import { customerApi } from "@/lib/customer-api";
import type { TenantMember } from "@/lib/types";

/** The role name the members endpoint returns for the TENANT_OWNER role. */
export const TENANT_OWNER_ROLE_NAME = "Tenant Owner";

/** Whether this member's roles include the tenant owner. */
export function holdsTenantOwnerRole(member: Pick<TenantMember, "roles"> | undefined | null): boolean {
  return !!member?.roles?.some((r) => r.name === TENANT_OWNER_ROLE_NAME);
}

/**
 * Whether the signed-in user is a tenant owner. Owners may approve their own requests,
 * so the screens use it to offer those actions; the server still makes the real decision.
 * False until known, and on any failure (the safer default: no extra actions offered).
 */
export function useIsTenantOwner(): boolean {
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const me = await customerApi.session();
        const members = asList<TenantMember>(
          await backend.get(`/api/v1/tenants/${encodeURIComponent(me.tenantId)}/members`),
        );
        const mine = members.find((m) => m.principalId === me.id && m.status === "ACTIVE");
        if (live) setIsOwner(holdsTenantOwnerRole(mine));
      } catch {
        if (live) setIsOwner(false);
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return isOwner;
}
