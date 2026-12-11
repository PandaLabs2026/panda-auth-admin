import { useRef, useState } from "react"
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query"
import { useSearchParams } from "react-router"

import ContextPanel from "@/components/patterns/ContextPanel"
import { useObjectPanelNavigation } from "@/components/object-panel-navigation"
import TenantApplicationAdmin, {
  applicationAdminPath, readApplicationAccess, updateApplicationAccess, useApplicationRegistrations,
  type Registration,
} from "@/components/tenant-application-admin"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiGet, serverError, usersV2Path, type PageResult, type UserSummary } from "@/lib/api"
import { useI18n } from "@/lib/i18n"

type Administrator = { subject: string; displayName: string | null; revision: number }
type Operation = { subject: string; actorSubject: string; active: boolean; revision: number; occurredAt: string }
type Account = { subject: string; displayName: string }
type View = "administrators" | "operations"

export default function ApplicationAdminsPage() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const { data: apps, error, isPending, refetch } = useApplicationRegistrations()
  const selected = apps?.find(app => app.instanceKey === params.get("app"))
  const [view, setView] = useState<View>("administrators")
  const [page, setPage] = useState(1)
  const [account, setAccount] = useState<Account | null>(null)
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [activeInstance, setActiveInstance] = useState(selected?.instanceKey)
  if (activeInstance !== selected?.instanceKey) {
    setActiveInstance(selected?.instanceKey)
    setView("administrators")
    setPage(1)
    setAccount(null)
    setSearchInput("")
    setSearch("")
  }
  const saving = useIsMutating({ mutationKey: ["application-admin-grant", selected?.instanceKey] }) > 0
  const returnFocus = useRef<HTMLElement | null>(null)
  const appButtons = useRef(new Map<string, HTMLButtonElement>())
  const queryClient = useQueryClient()
  const guard = useObjectPanelNavigation({
    selectionParam: "app", open: Boolean(selected), dirty: false, saving, onClose: () => select(null),
  })

  function select(app: Registration | null) {
    if (app?.instanceKey === selected?.instanceKey) return
    const next = new URLSearchParams(params)
    if (app) {
      next.set("app", app.instanceKey)
      returnFocus.current = appButtons.current.get(app.instanceKey) ?? null
    } else {
      next.delete("app")
      returnFocus.current = selected ? appButtons.current.get(selected.instanceKey) ?? null : null
    }
    setParams(next)
  }

  const key = ["application-admin-panel", selected?.instanceKey] as const
  const appPath = selected ? applicationAdminPath + "/" + encodeURIComponent(selected.instanceKey) : ""
  const administrators = useQuery({
    queryKey: [...key, "accounts", page],
    queryFn: () => apiGet<PageResult<Administrator>>(`${appPath}/accounts-v2?page=${page}&pageSize=20`),
    enabled: Boolean(selected) && view === "administrators",
    retry: false,
  })
  const operations = useQuery({
    queryKey: [...key, "operations", page],
    queryFn: () => apiGet<PageResult<Operation>>(`${appPath}/operations?page=${page}&pageSize=20`),
    enabled: Boolean(selected) && view === "operations",
    retry: false,
  })
  const searchResult = useQuery({
    queryKey: [...key, "search", search],
    queryFn: () => apiGet<PageResult<UserSummary>>(usersV2Path + "?" + new URLSearchParams({
      query: search, status: "0", pageSize: "20",
    })),
    enabled: Boolean(selected?.writesEnabled && search) && view === "administrators",
    retry: false,
  })
  const list = view === "administrators" ? administrators : operations
  const result = list.data

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t("应用管理员")}</h1>
      {isPending && <p role="status">{t("正在加载…")}</p>}
      {error && <div className="space-y-2">
        <p role="alert">{serverError(error)}</p>
        <Button variant="outline" onClick={() => void refetch()}>{t("重试")}</Button>
      </div>}
      {apps?.length === 0 && <p>{t("没有可管理的应用")}</p>}
      {apps && apps.length > 0 && <ul className="divide-y rounded-lg border">
        {apps.map(app => <li key={app.instanceKey} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3">
          <Button variant={selected?.instanceKey === app.instanceKey ? "secondary" : "ghost"} disabled={saving}
            ref={node => { if (node) appButtons.current.set(app.instanceKey, node); else appButtons.current.delete(app.instanceKey) }}
            onClick={() => select(app)}>{app.displayName}</Button>
          <code className="break-all text-xs text-muted-foreground">{app.instanceKey}</code>
        </li>)}
      </ul>}
      <ContextPanel closeLabel={t("关闭")} open={Boolean(selected)} guard={guard} objectId={selected?.instanceKey}
        title={selected?.displayName ?? t("应用管理员")} description={selected?.instanceKey}
        returnFocusRef={returnFocus} status={saving ? "saving" : list.isError ? "error" : list.isPending ? "loading" : "ready"}>
        {selected && <div className="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("应用管理员")}>
            <Button size="sm" variant={view === "administrators" ? "secondary" : "ghost"} disabled={saving}
              aria-pressed={view === "administrators"} onClick={() => { setPage(1); setView("administrators") }}>
              {t("管理员名单")}
            </Button>
            <Button size="sm" variant={view === "operations" ? "secondary" : "ghost"} disabled={saving}
              aria-pressed={view === "operations"} onClick={() => { setPage(1); setView("operations") }}>
              {t("授权记录")}
            </Button>
          </div>
          {list.isPending && <p role="status">{t("正在加载…")}</p>}
          {list.isError && <div className="space-y-2">
            <p role="alert">{serverError(list.error)}</p>
            <Button size="sm" variant="outline" onClick={() => void list.refetch()}>{t("重试")}</Button>
          </div>}
          {result?.total === 0 && <p>{t(view === "administrators" ? "没有已授予权限的账号" : "没有授权记录")}</p>}
          {view === "administrators" && administrators.data && <ul className="divide-y">
            {administrators.data.items.map(row => <li key={row.subject} className="flex items-center justify-between gap-2 py-2">
              <span className="break-all">
                {row.displayName || t("未设置名称")}
                <span className="block text-xs text-muted-foreground">{row.subject}</span>
              </span>
              {selected.writesEnabled && <Button size="sm" variant="outline" disabled={saving}
                onClick={() => setAccount({ subject: row.subject, displayName: row.displayName || row.subject })}>{t("管理权限")}</Button>}
            </li>)}
          </ul>}
          {view === "operations" && operations.data && <ul className="divide-y">
            {operations.data.items.map(row => <li key={JSON.stringify([row.subject, row.revision])} className="grid gap-1 py-2 text-sm">
              <span className="break-all">{t(row.active ? "已授予管理员权限" : "已撤销管理员权限")} · {row.subject}</span>
              <span className="break-all text-muted-foreground">{t("操作者")} {row.actorSubject}</span>
              <time dateTime={row.occurredAt}>{new Date(row.occurredAt).toLocaleString()}</time>
            </li>)}
          </ul>}
          {result && (page > 1 || result.total > result.pageSize) && <nav className="flex gap-2" aria-label={t("分页")}>
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("上一页")}</Button>
            <Button size="sm" variant="outline" disabled={page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}>{t("下一页")}</Button>
          </nav>}
          {view === "administrators" && (selected.writesEnabled ? <>
            <form className="space-y-2" onSubmit={event => { event.preventDefault(); setSearch(searchInput.trim()); setAccount(null) }}>
              <Label htmlFor="application-admin-account-search">{t("搜索可授权账号")}</Label>
              <div className="flex gap-2">
                <Input id="application-admin-account-search" value={searchInput} disabled={saving}
                  onChange={event => setSearchInput(event.target.value)} />
                <Button type="submit" size="sm" disabled={saving || !searchInput.trim()}>{t("搜索")}</Button>
              </div>
            </form>
            {search && searchResult.isPending && <p role="status">{t("正在加载…")}</p>}
            {searchResult.isError && <div>
              <p role="alert">{serverError(searchResult.error)}</p>
              <Button size="sm" variant="outline" onClick={() => void searchResult.refetch()}>{t("重试")}</Button>
            </div>}
            {searchResult.data?.total === 0 && <p>{t("没有匹配的账号")}</p>}
            {searchResult.data && <ul className="flex flex-wrap gap-2">
              {searchResult.data.items.map(user => <li key={user.id}>
                <Button variant="outline" size="sm" disabled={saving} onClick={() => setAccount({ subject: user.id, displayName: user.displayName || user.id })}>
                  {user.displayName ? `${user.displayName} · ${user.id}` : user.id}
                </Button>
              </li>)}
            </ul>}
            {account && <TenantApplicationAdmin account={account} apps={[selected]} fixedInstance={selected.instanceKey}
              read={readApplicationAccess} change={updateApplicationAccess}
              onChanged={() => queryClient.invalidateQueries({ queryKey: key })} />}
          </> : <p>{t("授权变更当前关闭")}</p>)}
        </div>}
      </ContextPanel>
    </div>
  )
}
