import { useId, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { ApiError, apiGet, apiSend, serverError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { Link } from "react-router"

export type Registration = { instanceKey: string; displayName: string; writesEnabled?: boolean }
type Access = { active: boolean; revision: number }
type AccessChange = { active: boolean; expectedRevision: number; operationId: string }
type Props = {
  account: { subject: string; displayName: string }
  apps: Registration[]
  read: (instanceKey: string, subject: string) => Promise<Access>
  change: (instanceKey: string, subject: string, request: AccessChange) => Promise<unknown>
  fixedInstance?: string
  readOnly?: boolean
  onChanged?: () => Promise<unknown>
}

export const applicationAdminPath = "/admin/api/tenant-application-admin/apps"

export function accountAccessPath(instanceKey: string, subject: string) {
  return applicationAdminPath + "/" + encodeURIComponent(instanceKey) + "/accounts/" + encodeURIComponent(subject)
}

export async function readApplicationAccess(instanceKey: string, subject: string): Promise<Access> {
  const access = await apiGet<Partial<Access> | null>(accountAccessPath(instanceKey, subject))
  if (typeof access?.active !== "boolean" || typeof access.revision !== "number" ||
      !Number.isSafeInteger(access.revision) || access.revision < 0) {
    throw new Error("服务返回了无效响应。")
  }
  return { active: access.active, revision: access.revision }
}

export function updateApplicationAccess(instanceKey: string, subject: string, request: AccessChange) {
  return apiSend("PUT", accountAccessPath(instanceKey, subject), request)
}

export function useApplicationRegistrations() {
  return useQuery({
    queryKey: ["admin", "tenant-application-admin", "apps"],
    queryFn: async () => {
      const apps = await apiGet<Registration[]>(applicationAdminPath).catch((error: unknown) => {
        // The server reports 404 when tenant application administration is unavailable on this deployment.
        if (error instanceof ApiError && error.status === 404) return []
        throw error
      })
      if (!Array.isArray(apps) || apps.some(app => typeof app?.instanceKey !== "string" ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(app.instanceKey) || typeof app.displayName !== "string" ||
          !app.displayName.trim()) || new Set(apps.map(app => app.instanceKey)).size !== apps.length)
        throw new Error("服务返回了无效响应。")
      return apps
    },
    retry: false,
  })
}

export function AccountApplicationAccess({ account }: Pick<Props, "account">) {
  const { data: apps } = useApplicationRegistrations()
  if (!apps?.length) return null
  return (
    <div className="sm:col-span-2">
      <TenantApplicationAdmin account={account} apps={apps} read={readApplicationAccess}
        change={updateApplicationAccess} readOnly />
    </div>
  )
}

export default function TenantApplicationAdmin(props: Props) {
  if (props.apps.length === 0) return null
  const scope = JSON.stringify([props.account.subject, props.apps.map(app => app.instanceKey)])
  return <ApplicationAccessEditor key={scope} {...props} />
}

function ApplicationAccessEditor({ account, apps, read, change, fixedInstance, readOnly, onChanged }: Props) {
  const { t } = useI18n()
  const selectId = useId()
  const headingId = useId()
  const [instance, setInstance] = useState(fixedInstance ?? "")
  const [draft, setDraft] = useState<AccessChange | null>(null)
  const selected = apps.find(app => app.instanceKey === instance)
  const query = useQuery({
    queryKey: ["admin", "tenant-application-admin", instance, account.subject],
    queryFn: () => read(instance, account.subject),
    enabled: selected !== undefined,
    retry: false,
  })
  const update = useMutation({
    mutationKey: ["application-admin-grant", instance],
    mutationFn: (request: AccessChange) => change(instance, account.subject, request),
    onSuccess: async () => { await Promise.all([query.refetch(), onChanged?.()]) },
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) await Promise.all([query.refetch(), onChanged?.()])
    },
  })

  const access = query.data
  const updateError = update.error instanceof ApiError && update.error.status === 409
    ? t("权限已由其他操作更新，请重新确认。")
    : update.error ? serverError(update.error) : null
  return (
    <section aria-labelledby={headingId} className="grid gap-3 rounded-lg border p-4">
      <h3 id={headingId} className="font-medium">{fixedInstance ? account.displayName : t("应用管理员权限")}</h3>
      {!fixedInstance && <div className="grid gap-2">
        <Label htmlFor={selectId}>{t("应用")}</Label>
        <select
          id={selectId}
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={selected?.instanceKey ?? ""}
          disabled={update.isPending || draft !== null}
          onChange={(event) => {
            update.reset()
            setInstance(event.target.value)
          }}
        >
          <option value="">{t("选择应用")}</option>
          {apps.map(app => <option key={app.instanceKey} value={app.instanceKey}>{app.displayName}</option>)}
        </select>
      </div>}
      {selected && query.isPending && <p role="status" className="text-sm text-muted-foreground">{t("正在读取应用权限…")}</p>}
      {selected && query.isError && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{serverError(query.error)}</p>
          <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => { void query.refetch() }}>{t("重试")}</Button>
        </div>
      )}
      {selected && access && !query.isError && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">{access.active ? t("已授予管理员权限") : t("未授予管理员权限")}</p>
          {readOnly && !fixedInstance && <Link className="underline" to={`/application-admins?app=${encodeURIComponent(instance)}`}>
            {t("打开应用管理")}
          </Link>}
          {!readOnly && <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={query.isFetching || update.isPending}
            onClick={() => {
              update.reset()
              setDraft({
                active: !access.active,
                expectedRevision: access.revision,
                operationId: crypto.randomUUID(),
              })
            }}
          >
            {access.active ? t("撤销权限") : t("授予权限")}
          </Button>}
        </div>
      )}
      {updateError && <p role="alert" className="text-sm text-destructive">{updateError}</p>}
      <Dialog open={draft !== null && selected !== undefined} onOpenChange={(open) => { if (!open) setDraft(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{draft?.active ? t("授予应用管理员权限") : t("撤销应用管理员权限")}</DialogTitle>
            <DialogDescription>
              {t("确认更改 {account} 在 {app} 的管理员权限。", { account: account.displayName, app: selected?.displayName ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDraft(null)}>{t("取消")}</Button>
            <Button type="button" disabled={!draft || !selected || query.isFetching || query.isError} onClick={() => {
              if (!draft || !selected) return
              setDraft(null)
              update.mutate(draft)
            }}>{draft?.active ? t("确认授予") : t("确认撤销")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
