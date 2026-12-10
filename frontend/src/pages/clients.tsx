import ContextPanel from "@/components/patterns/ContextPanel"
import { useObjectPanelNavigation } from "@/components/object-panel-navigation"
import { useAuthLeaveGuard } from "@/components/patterns/auth/context"
import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import ConfirmAction from "@/components/patterns/ConfirmAction"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { serverError, apiGet, apiSend, type ClientDetail, type ClientOptions, type ClientSummary, type PageResult } from "@/lib/api"
import { clearDraft, consumeDraft, saveDraft } from "@/lib/drafts"
import { notify } from "@/lib/notify"
import { useI18n } from "@/lib/i18n"
import { useOneTimeValue } from "@/hooks/use-one-time-value"

/** 白名单与权限勾选的草稿形态(#26):按 clientId 匹配恢复。 */
type ClientDraft = {
  redirectUris: string
  postLogoutUris: string
  permissions: string[]
}

/** 写操作失败的统一出口:服务端原文/en 词典译码后交给 notify 驻留展示。 */
function toUserMessage(cause: unknown): Error {
  return new Error(serverError(cause))
}

function positiveInteger(value: string | null, fallback: number, maximum: number): number {
  if (!value || !/^[1-9]\d*$/.test(value)) return fallback
  const number = Number(value)
  return Number.isSafeInteger(number) && number <= maximum ? number : fallback
}

/**
 * 客户端管理（0.3）：列表 / 详情 / 回调与登出白名单编辑 / 权限编辑（目录复选） / 密钥轮换。
 * 白名单与权限都是**整体替换**语义（与 server 的 upsert 口径一致）。
 * 选中客户端进 URL(#27);白名单/权限草稿经 sessionStorage 暂存(#26),MFA step-up 返回后恢复。
 * 保存/轮换结果统一走 notify(模板反馈约定);轮换确认经 ConfirmAction(第一方连带后果完整展示)。
 */
export default function ClientsPage() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const clientId = searchParams.get("client") || null
  const fullConfiguration = Boolean(clientId) && searchParams.get("configuration") === "1"
  const page = positiveInteger(searchParams.get("page"), 1, 2_147_483_647)
  const pageSize = positiveInteger(searchParams.get("pageSize"), 20, 50)

  const updateParams = useCallback(
    (patch: Record<string, string | null>, options?: { replace?: boolean }) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === "") next.delete(key)
            else next.set(key, value)
          }
          return next
        },
        { replace: options?.replace ?? false },
      )
    },
    [setSearchParams],
  )

  const [redirectUris, setRedirectUris] = useState("")
  const [postLogoutUris, setPostLogoutUris] = useState("")
  const [permissions, setPermissions] = useState<Set<string>>(new Set())
  const secret = useOneTimeValue(clientId)
  const secretNotice = secret.value
  const rotationResult = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (secretNotice) rotationResult.current?.scrollIntoView({ block: "nearest" })
  }, [secretNotice])

  // 读侧经 useQuery(P3 迁移):目录/选项常驻,详情键=[clientId](键语义取代乱序守卫——
  // 慢的旧详情只写进旧键缓存,不会覆盖新选中)。
  const listQuery = useQuery({
    queryKey: ["clients", page, pageSize],
    queryFn: () => apiGet<PageResult<ClientSummary>>(`/admin/api/clients?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`),
    retry: false,
  })
  const optionsQuery = useQuery({
    queryKey: ["clients-options"],
    queryFn: () => apiGet<ClientOptions>("/admin/api/clients/options"),
    retry: false,
  })
  const detailQuery = useQuery({
    queryKey: ["clients-detail", clientId],
    queryFn: () => apiGet<ClientDetail>(`/admin/api/clients/${encodeURIComponent(clientId!)}`),
    enabled: clientId !== null,
    retry: false,
  })
  const list = listQuery.data ?? null
  const listError = listQuery.error ? serverError(listQuery.error) : null
  const options = optionsQuery.data ?? null
  const optionsError = optionsQuery.error ? serverError(optionsQuery.error) : null
  const hydratedClient = useRef<string | null>(null)
  const selected = (clientId ? detailQuery.data : undefined) ?? null
  const clientsById = useRef(new Map<string, HTMLButtonElement>())
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const dirty = Boolean(selected && hydratedClient.current === selected.clientId && (
    redirectUris !== selected.redirectUris.join("\n") ||
    postLogoutUris !== selected.postLogoutRedirectUris.join("\n") ||
    JSON.stringify([...permissions].sort()) !== JSON.stringify([...selected.permissions].sort())))
  useAuthLeaveGuard(dirty, "未保存的客户端配置")
  useAuthLeaveGuard(busy, "进行中的客户端操作")
  const panelGuard = useObjectPanelNavigation({
    selectionParam: "client", modeParam: "configuration", open: clientId !== null, dirty, saving: busy,
    onClose: () => updateParams({ client: null, configuration: null }),
    onDiscard: () => {
      if (!selected) return
      setRedirectUris(selected.redirectUris.join("\n"))
      setPostLogoutUris(selected.postLogoutRedirectUris.join("\n"))
      setPermissions(new Set(selected.permissions))
    },
  })
  useEffect(() => {
    if (clientId) returnFocusRef.current = clientsById.current.get(clientId) ?? null
  }, [clientId, fullConfiguration])
  const detailError = detailQuery.error ? serverError(detailQuery.error) : null
  const totalPages = list ? Math.max(1, Math.ceil(list.total / pageSize)) : 1

  useEffect(() => {
    if (!listQuery.isSuccess || listQuery.isFetching || page <= totalPages) return
    updateParams({ page: String(totalPages), pageSize: String(pageSize) }, { replace: true })
  }, [listQuery.isSuccess, listQuery.isFetching, page, pageSize, totalPages, updateParams])

  // 详情落地(含保存后失效重取)同步表单;MFA step-up 草稿恢复(#26)带 clientId 匹配(consume 即弃)。
  useEffect(() => {
    if (!detailQuery.data || hydratedClient.current === detailQuery.data.clientId) return
    hydratedClient.current = detailQuery.data.clientId
    const saved = consumeDraft<{ clientId: string; draft: ClientDraft }>("clients.form")
    if (saved && saved.clientId === detailQuery.data.clientId) {
      setRedirectUris(saved.draft.redirectUris)
      setPostLogoutUris(saved.draft.postLogoutUris)
      setPermissions(new Set(saved.draft.permissions))
      return
    }
    setRedirectUris(detailQuery.data.redirectUris.join("\n"))
    setPostLogoutUris(detailQuery.data.postLogoutRedirectUris.join("\n"))
    setPermissions(new Set(detailQuery.data.permissions))
  }, [detailQuery.data])

  function splitUris(text: string): string[] {
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }

  async function saveUris() {
    if (!selected) return
    setBusy(true)
    saveDraft("clients.form", { clientId: selected.clientId, draft: { redirectUris, postLogoutUris, permissions: [...permissions] } })
    try {
      const updated = await apiSend<ClientDetail>("PUT", `/admin/api/clients/${encodeURIComponent(selected.clientId)}/redirect-uris`, {
        redirectUris: splitUris(redirectUris),
        postLogoutRedirectUris: splitUris(postLogoutUris),
      })
      clearDraft("clients.form")
      queryClient.setQueryData(["clients-detail", clientId], updated)
      await queryClient.invalidateQueries({ queryKey: ["clients"] })
      notify.success(t("白名单已更新。"))
    } catch (cause) {
      notify.failure(toUserMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function savePermissions() {
    if (!selected) return
    setBusy(true)
    saveDraft("clients.form", { clientId: selected.clientId, draft: { redirectUris, postLogoutUris, permissions: [...permissions] } })
    try {
      const updated = await apiSend<ClientDetail>("PUT", `/admin/api/clients/${encodeURIComponent(selected.clientId)}/permissions`, {
        permissions: [...permissions],
      })
      clearDraft("clients.form")
      queryClient.setQueryData(["clients-detail", clientId], updated)
      await queryClient.invalidateQueries({ queryKey: ["clients"] })
      notify.success(t("权限已更新。"))
    } catch (cause) {
      notify.failure(toUserMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function rotateSecret() {
    if (!selected) return
    const operation = secret.begin()
    try {
      const response = await apiSend<{ clientSecret: string }>("POST", `/admin/api/clients/${encodeURIComponent(selected.clientId)}/rotate-secret`)
      // 一次性密钥不走 toast(3s 自动消失):常驻卡片展示,显式关闭才消失。
      operation.reveal(response.clientSecret)
      await queryClient.invalidateQueries({ queryKey: ["clients"] })
    } catch (cause) {
      throw toUserMessage(cause)
    }
  }

  // 保留名单由 server 的 FirstPartyClients.All 派生（不是前端硬编码列表）；server 端同时硬拒绝写。
  const isFirstParty = selected?.isFirstParty ?? false

  return (
    <div className="space-y-6">
      {listError && <p role="alert" className="text-destructive">{listError}</p>}
      {fullConfiguration && <>
        <Button variant="outline" onClick={() => updateParams({ configuration: null })} disabled={busy}>{t("返回客户端列表")}</Button>
        {detailError && <p role="alert" className="text-destructive">{detailError}</p>}
      </>}
      {isFirstParty && (
        <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
          {t("第一方/平台客户端由部署流程维护，管理台只读。")}
        </p>
      )}

      {!fullConfiguration && <>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("客户端（{total}）", { total: list?.total ?? (listError ? "—" : "…") })}</CardTitle>
            <CardDescription>{t("点击查看与编辑；机密客户端（confidential）持有密钥，公共客户端（public）依赖 PKCE。")}</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            <Table className="min-w-[48rem] text-sm">
              <TableHeader>
                <TableRow className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <TableHead className="px-4 py-3 font-medium">Client ID</TableHead>
                  <TableHead className="px-4 py-3 font-medium">{t("名称")}</TableHead>
                  <TableHead className="px-4 py-3 font-medium">{t("类型")}</TableHead>
                  <TableHead className="px-4 py-3 font-medium">{t("授权方式")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(list?.items ?? []).map((client) => (
                  <TableRow
                    key={client.clientId}
                    className={`border-b last:border-0 hover:bg-muted/20 ${clientId === client.clientId ? "bg-primary/5" : ""}`}
                  >
                    <TableCell className="px-4 py-3 font-mono text-xs">
                      <button type="button" className="text-left underline-offset-4 hover:underline focus-visible:outline-2"
                        ref={node => { if (node) clientsById.current.set(client.clientId, node); else clientsById.current.delete(client.clientId) }}
                        onClick={() => updateParams({ client: client.clientId, configuration: null })}>{client.clientId}</button>
                    </TableCell>
                    <TableCell className="px-4 py-3">{client.displayName ?? "—"}</TableCell>
                    <TableCell className="px-4 py-3 text-muted-foreground">{client.clientType}</TableCell>
                    <TableCell className="px-4 py-3 text-muted-foreground">{client.consentType}</TableCell>
                  </TableRow>
                ))}
                {/* 加载与空态区分(#31):此前 clients 表既无加载态也无空态。 */}
                {!list && !listError && (
                  <TableRow>
                    <TableCell colSpan={4} className="px-4 py-8 text-center text-muted-foreground">
                      {t("正在加载…")}
                    </TableCell>
                  </TableRow>
                )}
                {list && list.items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="px-4 py-8 text-center text-muted-foreground">
                      {t("没有客户端")}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">{t("第 {page} / {totalPages} 页", { page, totalPages: list ? totalPages : "…" })}</span>
          <div className="space-x-2">
            <Button variant="outline" size="sm" disabled={page <= 1}
              onClick={() => updateParams({ page: String(page - 1), pageSize: String(pageSize) })}>
              {t("上一页")}
            </Button>
            <Button variant="outline" size="sm" disabled={!list || page >= totalPages}
              onClick={() => updateParams({ page: String(page + 1), pageSize: String(pageSize) })}>
              {t("下一页")}
            </Button>
          </div>
        </div>
      </>}

      <ContextPanel closeLabel={t("关闭")} open={Boolean(clientId) && (!fullConfiguration || panelGuard.confirmOpen)}
        guard={panelGuard} objectId={clientId ?? undefined}
        title={selected ? t("回调 / 登出白名单 · {id}", { id: selected.clientId }) : t("客户端管理")}
        description={selected?.displayName ?? undefined} returnFocusRef={returnFocusRef}
        status={busy ? "saving" : detailError ? "error" : detailQuery.isPending ? "loading" : "ready"}>
        {detailError && <p role="alert" className="text-destructive">{detailError}</p>}
        {detailQuery.isPending && <p role="status">{t("正在加载…")}</p>}
        {selected && <div className="space-y-3">
          <dl className="grid grid-cols-[1fr_auto] gap-2 text-sm">
            <dt>{t("回调白名单")}</dt><dd>{selected.redirectUris.length}</dd>
            <dt>{t("登出白名单")}</dt><dd>{selected.postLogoutRedirectUris.length}</dd>
            <dt>{t("权限")}</dt><dd>{selected.permissions.length}</dd>
          </dl>
          <Button variant="outline" onClick={() => updateParams({ configuration: "1" })} disabled={busy}>
            {t("打开完整配置")}
          </Button>
        </div>}
      </ContextPanel>

      {selected && fullConfiguration && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("回调 / 登出白名单 · {id}", { id: selected.clientId })}</CardTitle>
              <CardDescription>{t("每行一个 URL；保存为整体替换。")}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="redirect">{t("RedirectUris（至少一条）")}</Label>
                <div className="min-w-0 overflow-x-auto">
                  <Textarea
                    id="redirect"
                    className="min-h-28 min-w-0 font-mono text-xs"
                    value={redirectUris}
                    readOnly={isFirstParty}
                    onChange={(event) => setRedirectUris(event.target.value)}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="postlogout">PostLogoutRedirectUris</Label>
                <div className="min-w-0 overflow-x-auto">
                  <Textarea
                    id="postlogout"
                    className="min-h-28 min-w-0 font-mono text-xs"
                    value={postLogoutUris}
                    readOnly={isFirstParty}
                    onChange={(event) => setPostLogoutUris(event.target.value)}
                  />
                </div>
              </div>
              <div className="md:col-span-2">
                <Button size="sm" disabled={busy || isFirstParty} onClick={() => void saveUris()}>
                  {t("保存白名单")}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("权限")}</CardTitle>
              <CardDescription>{t("复选即启用；保存为整体替换，服务端校验未知形态。")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {optionsError ? (
                <p role="alert" className="text-sm text-destructive">{optionsError}</p>
              ) : (
                (options?.permissionGroups ?? []).map((group) => (
                  <div key={group.group}>
                    <p className="mb-2 text-xs font-medium text-muted-foreground">{group.group}</p>
                    <div className="flex flex-wrap gap-3">
                      {group.options.map((permission) => (
                        <label key={permission} className="flex items-center gap-1.5 text-xs">
                          <Checkbox
                            checked={permissions.has(permission)}
                            disabled={isFirstParty}
                            onCheckedChange={(checked) => {
                              const next = new Set(permissions)
                              if (checked === true) next.add(permission)
                              else next.delete(permission)
                              setPermissions(next)
                            }}
                          />
                          <code>{permission}</code>
                        </label>
                      ))}
                    </div>
                  </div>
                ))
              )}
              {(selected.requirements ?? []).length > 0 && (
                <p className="text-xs text-muted-foreground">{t("既有要求（只读）：{list}", { list: selected.requirements.join("、") })}</p>
              )}
              <Button size="sm" disabled={busy || isFirstParty} onClick={() => void savePermissions()}>
                {t("保存权限")}
              </Button>
            </CardContent>
          </Card>

          {selected.clientType === "confidential" && (
            <Card className="border-warning/40">
              <CardHeader>
                <CardTitle className="text-base text-warning">{t("密钥轮换")}</CardTitle>
                <CardDescription>
                  {isFirstParty
                    ? t("第一方/平台客户端由部署流程维护，管理台不提供密钥轮换。")
                    : t("生成 32 字节随机密钥，明文只显示一次；旧密钥与既有令牌立即作废。")}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ConfirmAction
                  trigger={
                    <Button size="sm" variant="outline" disabled={busy || isFirstParty}>
                      {t("轮换密钥")}
                    </Button>
                  }
                  title={t("轮换 {id} 的密钥？", { id: selected.clientId })}
                  description={t("旧密钥与既有令牌立即作废，新密钥仅显示一次。")}
                  confirmLabel={t("轮换密钥")}
                  successMessage={t("密钥已轮换")}
                  onConfirm={rotateSecret}
                />
                {secretNotice && (
                  <div ref={rotationResult} role="status" className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
                    <span className="text-warning">{t("新密钥（仅显示一次）：")}</span>
                    <code className="min-w-0 break-all rounded bg-card px-2 py-1 font-mono text-base dark:bg-muted">{secretNotice}</code>
                    <Button variant="ghost" size="sm" className="ml-auto h-7" onClick={secret.clear}>
                      {t("关闭")}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
