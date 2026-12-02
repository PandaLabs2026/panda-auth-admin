import { useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import ApplicationRoleGrants from "./application-role-grants"

import ConfirmAction from "@/components/patterns/ConfirmAction"
import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type Role = { roleKey: string; displayName: string; protected: boolean; resources: string[]; description?: string | null }
const endpoint = "/admin/api/application-roles"
const delegationEndpoint = "/admin/api/application-role-delegations"
const emptyRole: Role = { roleKey: "", displayName: "", protected: false, resources: [] }

export default function ApplicationRoles({ applicationKey, displayName }: { applicationKey: string; displayName: string }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [draft, setDraft] = useState(emptyRole)
  const [subject, setSubject] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const appQuery = new URLSearchParams({ applicationKey })
  const rolesKey = ["application-roles", applicationKey]
  const delegationKey = ["application-role-delegations", applicationKey, subject]
  const roles = useQuery({
    queryKey: rolesKey,
    queryFn: () => apiGet<Role[]>(`${endpoint}?${appQuery}`),
    retry: false,
  })
  const bindings = useQuery({
    queryKey: ["application-bindings", applicationKey],
    queryFn: () => apiGet<{ kind: string; identifier: string }[]>(`/admin/api/application-bindings?${appQuery}`),
    retry: false,
  })
  const administrators = useQuery({
    queryKey: ["application-administrators", applicationKey],
    queryFn: () => apiGet<{ subject: string; userName: string; eligible: boolean }[]>(`/admin/api/application-administrators?${appQuery}`),
    retry: false,
  })
  const delegations = useQuery({
    queryKey: delegationKey,
    queryFn: () => apiGet<string[]>(`${delegationEndpoint}?${new URLSearchParams({ applicationKey, subject })}`),
    enabled: subject !== "",
    retry: false,
  })
  useAuthLeaveGuard(busy || Boolean(draft.roleKey || draft.displayName || draft.protected || draft.resources.length), "未保存的应用角色")
  const resources = bindings.data?.filter(binding => binding.kind === "resource") ?? []
  const selectedAdministrator = administrators.data?.find(administrator => administrator.subject === subject)
  const configuredRoles = roles.data?.filter(role => role.resources.length > 0) ?? []
  const delegatedKeys = delegations.data
  const queryError = roles.error ?? bindings.error ?? administrators.error ?? delegations.error

  async function change(method: "POST" | "PUT" | "DELETE", path: string, body: object) {
    setBusy(true)
    setError(null)
    try {
      await apiSend(method, path, { applicationKey, ...body })
      if (method === "POST") setDraft(emptyRole)
      if (path === endpoint) await client.invalidateQueries({ queryKey: rolesKey })
      if (method !== "POST") await client.invalidateQueries({ queryKey: ["application-role-delegations", applicationKey] })
    } catch (cause) {
      throw new Error(serverError(cause))
    } finally {
      setBusy(false)
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void change("POST", endpoint, { ...draft, roleKey: draft.roleKey.trim(), displayName: draft.displayName.trim() })
      .catch(cause => setError(serverError(cause)))
  }

  function configureResources(event: FormEvent<HTMLFormElement>, roleKey: string) {
    event.preventDefault()
    const selected = new FormData(event.currentTarget).getAll("resource")
    if (selected.length === 0) {
      setError(t("请选择至少一个适用 API 资源。"))
      return
    }
    void change("PUT", endpoint, { roleKey, resources: selected }).catch(cause => setError(serverError(cause)))
  }

  return (
    <section className="mt-4 space-y-4 rounded-md border p-4" aria-labelledby="application-role-heading">
      <h2 id="application-role-heading" className="font-medium">{t("{name} 的角色", { name: displayName })}</h2>
      {queryError && <p role="alert" className="text-destructive">{serverError(queryError)}</p>}
      {roles.isPending && <p role="status">{t("正在加载…")}</p>}
      {roles.data?.length === 0 && <p className="text-muted-foreground">{t("尚未定义应用角色")}</p>}
      {roles.data && roles.data.length > 0 && (
        <ul className="divide-y">
          {roles.data.map(role => (
            <li key={role.roleKey} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 break-words">
                <div>{role.displayName} <span className="font-mono text-muted-foreground">{role.roleKey}</span>
                  {role.protected && <span className="ml-2 text-muted-foreground">{t("受保护角色")}</span>}
                </div>
                {role.description && <p className="text-sm">{role.description}</p>}
                <p className="text-sm text-muted-foreground">{role.resources.length > 0 ? role.resources.join(", ") : t("待配置 API 资源")}</p>
                {role.resources.length === 0 && resources.length > 0 && (
                  <details className="mt-2">
                    <summary>{t("配置适用资源")}</summary>
                    <form onSubmit={event => configureResources(event, role.roleKey)}>
                      <fieldset disabled={busy} className="space-y-2 pt-1">
                        <legend className="sr-only">{t("适用 API 资源")}</legend>
                        {resources.map(({ identifier }) => (
                          <label key={identifier} className="flex items-center gap-2 break-all">
                            <input name="resource" type="checkbox" value={identifier} />
                            {identifier}
                          </label>
                        ))}
                        <Button type="submit" size="sm">{t("保存适用资源")}</Button>
                      </fieldset>
                    </form>
                  </details>
                )}
              </div>
              <ConfirmAction
                trigger={<Button size="sm" variant="outline">{t("删除角色")}</Button>}
                title={t("删除角色 {name}", { name: role.displayName })}
                description={t("该角色的可授予范围也会一并移除。")}
                confirmLabel={t("删除角色")}
                cancelLabel={t("取消")}
                disabled={busy}
                onConfirm={() => change("DELETE", endpoint, { roleKey: role.roleKey })}
              />
            </li>
          ))}
        </ul>
      )}
      {bindings.isSuccess && resources.length === 0 && <p className="text-muted-foreground">{t("先绑定 API 资源，再创建角色。")}</p>}
      {resources.length > 0 && (
        <form onSubmit={create} className="space-y-2">
          <fieldset disabled={busy || !roles.isSuccess} className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <div className="min-w-40 flex-1 space-y-1.5">
                <Label htmlFor="application-role-key">{t("角色标识")}</Label>
                <Input id="application-role-key" required maxLength={63} pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*"
                  value={draft.roleKey} onChange={event => setDraft({ ...draft, roleKey: event.target.value })} />
              </div>
              <div className="min-w-40 flex-1 space-y-1.5">
                <Label htmlFor="application-role-name">{t("角色名称")}</Label>
                <Input id="application-role-name" required maxLength={100}
                  value={draft.displayName} onChange={event => setDraft({ ...draft, displayName: event.target.value })} />
              </div>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.protected} onChange={event => setDraft({ ...draft, protected: event.target.checked })} />
              {t("受保护角色")}
            </label>
            <fieldset className="space-y-1">
              <legend>{t("适用 API 资源")}</legend>
              {resources.map(({ identifier }) => (
                <label key={identifier} className="flex items-center gap-2 break-all">
                  <input type="checkbox" checked={draft.resources.includes(identifier)}
                    onChange={event => setDraft({ ...draft, resources: event.target.checked
                      ? [...draft.resources, identifier] : draft.resources.filter(resource => resource !== identifier) })} />
                  {identifier}
                </label>
              ))}
            </fieldset>
            <Button type="submit" disabled={draft.resources.length === 0}>{t("创建角色")}</Button>
          </fieldset>
        </form>
      )}
      {administrators.data && administrators.data.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <Label htmlFor="application-role-administrator">{t("应用管理员")}</Label>
          <select id="application-role-administrator" className="h-9 w-full rounded-md border bg-background px-2"
            disabled={busy} value={subject} onChange={event => setSubject(event.target.value)}>
            <option value="">{t("请选择")}</option>
            {administrators.data.map(admin => <option key={admin.subject} value={admin.subject}>{admin.userName}</option>)}
          </select>
          {subject && delegations.isPending && <p role="status">{t("正在加载…")}</p>}
          {delegatedKeys && configuredRoles.filter(role => !role.protected).map(role => {
            const allowed = delegatedKeys.includes(role.roleKey)
            return (
              <div key={role.roleKey} className="flex flex-wrap items-center justify-between gap-2">
                <span>{role.displayName}</span>
                <Button size="sm" variant="outline" disabled={busy || (!allowed && !selectedAdministrator?.eligible)}
                  aria-label={t(allowed ? "取消授予 {name}" : "允许授予 {name}", { name: role.displayName })}
                  onClick={() => void change("PUT", delegationEndpoint, { subject, roleKey: role.roleKey, allowed: !allowed })
                    .catch(cause => setError(serverError(cause)))}>
                  {t(allowed ? "取消授予" : "允许授予")}
                </Button>
              </div>
            )
          })}
        </div>
      )}
      {configuredRoles.length > 0 && <ApplicationRoleGrants applicationKey={applicationKey} roles={configuredRoles} />}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
