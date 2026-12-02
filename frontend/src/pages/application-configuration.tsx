import { useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiGet, apiSend, serverError, type PageResult, type UserSummary } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type Administrator = { subject: string; userName: string; eligible: boolean }
type Application = { key: string; displayName: string; status: string }

const administratorsEndpoint = "/admin/api/application-administrators"
const stateEndpoint = "/admin/api/application-state"

export default function ApplicationConfiguration({ application }: { application: Application }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const applicationKey = application.key
  const queryKey = ["application-administrators", applicationKey]
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [subject, setSubject] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const administrators = useQuery({
    queryKey,
    queryFn: () => apiGet<Administrator[]>(`${administratorsEndpoint}?${new URLSearchParams({ applicationKey })}`),
    retry: false,
  })
  const candidates = useQuery({
    queryKey: ["application-administrator-candidates", query],
    queryFn: () => apiGet<PageResult<UserSummary>>(`/admin/api/users?${new URLSearchParams({ query, status: "Active", pageSize: "20" })}`),
    enabled: query.length > 0,
    retry: false,
  })
  const enabled = application.status === "enabled"
  useAuthLeaveGuard(busy, "正在修改应用配置")

  async function change(method: "POST" | "PUT" | "DELETE", endpoint: string, data: object) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await apiSend(method, endpoint, { applicationKey, ...data })
      if (method === "POST") setSubject("")
      await queryClient.invalidateQueries({ queryKey: method === "PUT" ? ["applications"] : queryKey })
    } catch (cause) {
      setError(serverError(cause))
    } finally {
      setBusy(false)
    }
  }

  function searchAccounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubject("")
    setQuery(search.trim())
  }

  function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (subject) void change("POST", administratorsEndpoint, { subject })
  }

  const available = candidates.data?.items.filter(candidate =>
    !administrators.data?.some(administrator => administrator.subject === candidate.id))

  return (
    <section className="mt-4 space-y-4 rounded-md border p-4" aria-labelledby="application-configuration-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="application-configuration-heading" className="font-medium">{t("管理 {name}", { name: application.displayName })}</h2>
        <Button size="sm" variant={enabled ? "outline" : "default"} disabled={busy || !administrators.isSuccess}
          onClick={() => void change("PUT", stateEndpoint, { status: enabled ? "disabled" : "enabled" })}>
          {t(enabled ? "停用应用" : "启用应用")}
        </Button>
      </div>
      <h3 className="font-medium">{t("应用管理员")}</h3>
      {administrators.isPending && <p role="status">{t("正在加载…")}</p>}
      {administrators.error && <p role="alert" className="text-destructive">{serverError(administrators.error)}</p>}
      {administrators.data?.length === 0 && <p className="text-muted-foreground">{t("尚未指定应用管理员")}</p>}
      {administrators.data && administrators.data.length > 0 && (
        <ul className="divide-y">
          {administrators.data.map(administrator => (
            <li key={administrator.subject} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{administrator.userName} {!administrator.eligible && <span className="text-muted-foreground">{t("当前不可用")}</span>}</span>
              <Button size="sm" variant="outline" disabled={busy}
                aria-label={t("撤销 {name} 的委派", { name: administrator.userName })}
                onClick={() => void change("DELETE", administratorsEndpoint, { subject: administrator.subject })}>
                {t("撤销委派")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={searchAccounts}>
        <fieldset disabled={busy || !administrators.isSuccess} className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="application-administrator-search">{t("用户名或邮箱")}</Label>
            <Input id="application-administrator-search" required maxLength={256} value={search}
              onChange={event => setSearch(event.target.value)} />
          </div>
          <Button type="submit" variant="outline">{t("查找账号")}</Button>
        </fieldset>
      </form>
      {query && candidates.isPending && <p role="status">{t("正在加载…")}</p>}
      {candidates.error && <p role="alert" className="text-destructive">{serverError(candidates.error)}</p>}
      {available?.length === 0 && <p className="text-muted-foreground">{t("没有可选账号")}</p>}
      {available && available.length > 0 && (
        <form onSubmit={assign}>
          <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1 space-y-1.5">
              <Label htmlFor="application-administrator-candidate">{t("选择账号")}</Label>
              <select id="application-administrator-candidate" className="h-9 w-full rounded-md border bg-background px-2"
                value={subject} onChange={event => setSubject(event.target.value)} required>
                <option value="">{t("请选择")}</option>
                {available.map(candidate => <option key={candidate.id} value={candidate.id}>
                  {candidate.userName}{candidate.email ? ` (${candidate.email})` : ""}
                </option>)}
              </select>
            </div>
            <Button type="submit" disabled={!subject}>{t("指定应用管理员")}</Button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
