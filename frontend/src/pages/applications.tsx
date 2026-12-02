import { useState, type FormEvent } from "react"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"

import ApplicationBindings from "./application-bindings"
import ApplicationConfiguration from "./application-configuration"
import ApplicationRoles from "./application-roles"

import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { apiGet, apiSend, serverError, type PageResult } from "@/lib/api"
import { useSession } from "@/lib/auth"
import { useI18n } from "@/lib/i18n"
import { notify } from "@/lib/notify"

type ApplicationDraft = { key: string; displayName: string; adminUrl: string }
type ApplicationSummary = ApplicationDraft & { status: string }

const emptyDraft: ApplicationDraft = { key: "", displayName: "", adminUrl: "" }
const endpoint = "/admin/api/applications"
const pageSize = 20

export default function ApplicationsPage() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const { data: session } = useSession()
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<{ key: string; panel: "configuration" | "bindings" | "roles" } | null>(null)
  const [draft, setDraft] = useState<ApplicationDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const applications = useQuery({
    queryKey: ["applications", page],
    queryFn: () => apiGet<PageResult<ApplicationSummary>>(`${endpoint}?page=${page}&pageSize=${pageSize}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  useAuthLeaveGuard(saving || Boolean(draft && Object.values(draft).some(Boolean)), "未保存的应用登记")

  function updateDraft(field: keyof ApplicationDraft, value: string) {
    setDraft(current => current && { ...current, [field]: value })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      await apiSend<ApplicationSummary>("POST", endpoint, {
        key: draft.key.trim(),
        displayName: draft.displayName.trim(),
        adminUrl: draft.adminUrl.trim(),
      })
      setDraft(null)
      setPage(1)
      await queryClient.invalidateQueries({ queryKey: ["applications"] })
      notify.success(t("应用已登记为草稿"))
    } catch (cause) {
      setSaveError(serverError(cause))
    } finally {
      setSaving(false)
    }
  }

  const data = applications.data
  const selected = data?.items.find(application => application.key === detail?.key)
  function toggle(key: string, panel: NonNullable<typeof detail>["panel"]) {
    setDetail(detail?.key === key && detail.panel === panel ? null : { key, panel })
  }
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize))

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{t("应用")}</CardTitle>
          {!draft && <Button onClick={() => setDraft(emptyDraft)}>{t("登记应用")}</Button>}
        </CardHeader>
        <CardContent>
          {draft && (
            <form onSubmit={submit} className="mb-6 space-y-3 rounded-md border p-4">
              <fieldset disabled={saving} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="application-key">{t("应用标识")}</Label>
                  <Input id="application-key" value={draft.key} onChange={event => updateDraft("key", event.target.value)}
                    required maxLength={63} pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="application-name">{t("应用名称")}</Label>
                  <Input id="application-name" value={draft.displayName} onChange={event => updateDraft("displayName", event.target.value)}
                    required maxLength={100} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="application-url">{t("应用 Admin 地址")}</Label>
                  <Input id="application-url" type="url" value={draft.adminUrl} onChange={event => updateDraft("adminUrl", event.target.value)}
                    required maxLength={2048} placeholder="https://reports.example/admin" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit">{t(saving ? "正在保存…" : "保存草稿")}</Button>
                  <Button type="button" variant="outline" onClick={() => { setDraft(null); setSaveError(null) }}>{t("取消")}</Button>
                </div>
              </fieldset>
              {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
            </form>
          )}
          {applications.error && <p role="alert" className="mb-3 text-sm text-destructive">{serverError(applications.error)}</p>}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("应用名称")}</TableHead>
                <TableHead>{t("应用标识")}</TableHead>
                <TableHead>{t("应用 Admin 地址")}</TableHead>
                <TableHead>{t("状态")}</TableHead>
                <TableHead>{t("操作")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {applications.isPending && <TableRow><TableCell colSpan={5}>{t("正在加载…")}</TableCell></TableRow>}
              {data?.items.length === 0 && <TableRow><TableCell colSpan={5}>{t("尚未登记应用")}</TableCell></TableRow>}
              {data?.items.map(application => (
                <TableRow key={application.key}>
                  <TableCell>{application.displayName}</TableCell>
                  <TableCell className="font-mono text-sm">{application.key}</TableCell>
                  <TableCell className="max-w-xs whitespace-normal break-all">{application.adminUrl}</TableCell>
                  <TableCell>{t(application.status === "enabled" ? "已启用" : application.status === "disabled" ? "已停用" : "草稿")}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" aria-expanded={detail?.key === application.key && detail.panel === "configuration"}
                        onClick={() => toggle(application.key, "configuration")}
                      >{t("管理应用")}</Button>
                      {application.status !== "enabled" && (
                        <Button size="sm" variant="outline" aria-expanded={detail?.key === application.key && detail.panel === "bindings"}
                          onClick={() => toggle(application.key, "bindings")}
                        >{t("管理绑定")}</Button>
                      )}
                      <Button size="sm" variant="outline" aria-expanded={detail?.key === application.key && detail.panel === "roles"}
                        onClick={() => toggle(application.key, "roles")}>{t("应用角色")}</Button>
                      {session?.applicationAccessEnabled && (
                        <Button size="sm" variant="outline" asChild>
                          <a href={`/app-access/?applicationKey=${encodeURIComponent(application.key)}`}>{t("应用授权入口")}</a>
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {selected && detail?.panel === "configuration" && <ApplicationConfiguration key={selected.key} application={selected} />}
          {selected && detail?.panel === "bindings" && selected.status !== "enabled" && (
            <ApplicationBindings key={selected.key} applicationKey={selected.key} displayName={selected.displayName} />
          )}
          {selected && detail?.panel === "roles" && <ApplicationRoles key={selected.key} applicationKey={selected.key} displayName={selected.displayName} />}
          {totalPages > 1 && (
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <span className="text-sm text-muted-foreground">{t("第 {page} / {totalPages} 页", { page, totalPages })}</span>
              <Button size="sm" variant="outline" disabled={applications.isFetching || page <= 1} onClick={() => setPage(page - 1)}>{t("上一页")}</Button>
              <Button size="sm" variant="outline" disabled={applications.isFetching || page >= totalPages} onClick={() => setPage(page + 1)}>{t("下一页")}</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
