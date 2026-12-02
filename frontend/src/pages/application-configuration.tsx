import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import ApplicationAccountPicker from "./application-account-picker"

import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { Button } from "@/components/ui/button"
import { apiGet, apiSend, serverError } from "@/lib/api"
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
  const [subject, setSubject] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const administrators = useQuery({
    queryKey,
    queryFn: () => apiGet<Administrator[]>(`${administratorsEndpoint}?${new URLSearchParams({ applicationKey })}`),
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
      <ApplicationAccountPicker subject={subject} onSubjectChange={setSubject}
        excludedSubjects={administrators.data?.map(administrator => administrator.subject)}
        disabled={busy || !administrators.isSuccess}>
        <Button type="button" disabled={!subject}
          onClick={() => void change("POST", administratorsEndpoint, { subject })}>{t("指定应用管理员")}</Button>
      </ApplicationAccountPicker>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
