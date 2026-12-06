import React, { useEffect, useMemo, useRef, useState } from 'react'
import type {
  OpenCodeApiStyle,
  OpenCodeConfigData,
  OpenCodeDetectedModel,
  OpenCodeModelDetectResult,
  OpenCodeProviderItem
} from '@shared/types'
import {
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Radar,
  Save,
  Search,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface OpenCodeProvidersSectionProps {
  onConfigChanged?: () => void
  onToast: (msg: string) => void
}

type ProviderFilter = 'configured' | 'popular' | 'all'

export const OpenCodeProvidersSection: React.FC<OpenCodeProvidersSectionProps> = ({
  onConfigChanged,
  onToast
}) => {
  const { t } = useI18n()
  const [config, setConfig] = useState<OpenCodeConfigData | null>(null)
  const [providers, setProviders] = useState<OpenCodeProviderItem[]>([])
  const [selectedId, setSelectedId] = useState<string>('openai')
  const [filter, setFilter] = useState<ProviderFilter>('popular')
  const [query, setQuery] = useState('')

  // Form state for currently selected provider
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [baseURLInput, setBaseURLInput] = useState('')
  const [saving, setSaving] = useState(false)

  // Model detection state
  const [detectingProviderId, setDetectingProviderId] = useState<string | null>(null)
  const detectSeqRef = useRef(0)
  const [detectResult, setDetectResult] = useState<OpenCodeModelDetectResult | null>(null)
  const [modelFilter, setModelFilter] = useState('')

  // Custom relay creation state
  const [addingCustom, setAddingCustom] = useState(false)
  const [customId, setCustomId] = useState('')
  const [customName, setCustomName] = useState('')
  const [customStyle, setCustomStyle] = useState<OpenCodeApiStyle>('openai')
  const [customBaseURL, setCustomBaseURL] = useState('')
  const [customApiKey, setCustomApiKey] = useState('')

  const loadAll = async (keepSelection = true) => {
    const [cfg, list] = await Promise.all([
      window.api.readOpenCodeConfig(),
      window.api.listOpenCodeProviders()
    ])
    setConfig(cfg)
    setProviders(list)

    const configuredList = list.filter((p) => p.configured)
    if (!keepSelection) {
      const modelProv = cfg.model.includes('/') ? cfg.model.split('/')[0] : ''
      const target =
        (modelProv && list.some((p) => p.id === modelProv) ? modelProv : null) ??
        configuredList[0]?.id ??
        list[0]?.id ??
        'openai'
      setSelectedId(target)
      if (configuredList.length > 0) setFilter('configured')
    }
  }

  useEffect(() => {
    void loadAll(false)
  }, [])

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedId) ?? providers[0] ?? null,
    [providers, selectedId]
  )

  useEffect(() => {
    if (!selectedProvider) return
    setApiKeyInput(selectedProvider.apiKey)
    setBaseURLInput(selectedProvider.baseURL)
    setShowKey(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProvider?.id, selectedProvider?.apiKey, selectedProvider?.baseURL])

  const providerId = selectedProvider?.id
  const providerIdRef = useRef(providerId)
  providerIdRef.current = providerId
  const detecting = detectingProviderId === providerId

  useEffect(() => {
    setDetectResult(null)
    setModelFilter('')
    setDetectingProviderId(null)
    return () => { ++detectSeqRef.current }
  }, [providerId, apiKeyInput, baseURLInput])

  const configuredCount = useMemo(
    () => providers.filter((p) => p.configured).length,
    [providers]
  )

  const filteredProviders = useMemo(() => {
    const q = query.trim().toLowerCase()
    return providers.filter((p) => {
      if (!q) {
        if (filter === 'configured') return p.configured
        if (filter === 'popular') return p.popularRank !== null || p.configured
        return true
      }
      const haystack = [p.id, p.name, ...p.searchAliases, ...p.env].join(' ').toLowerCase()
      return haystack.includes(q)
    })
  }, [providers, filter, query])

  const displayedModels = useMemo((): OpenCodeDetectedModel[] => {
    if (!selectedProvider) return []
    const q = modelFilter.trim().toLowerCase()
    if (detectResult && detectResult.providerId === selectedProvider.id && detectResult.models.length > 0) {
      return detectResult.models.filter(
        (m) => !q || m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q)
      )
    }
    const fallbackIds = Array.from(
      new Set([...selectedProvider.customModels, ...selectedProvider.featuredModels])
    )
    return fallbackIds
      .filter((id) => !q || id.toLowerCase().includes(q))
      .map((id) => ({
        id,
        fullId: `${selectedProvider.id}/${id}`,
        source: 'opencode' as const
      }))
  }, [selectedProvider, detectResult, modelFilter])

  const handleSaveProvider = async () => {
    if (!selectedProvider) return
    setSaving(true)
    try {
      const res = await window.api.saveOpenCodeProvider({
        id: selectedProvider.id,
        apiKey: apiKeyInput,
        baseURL: baseURLInput,
        isCustom: selectedProvider.isCustom,
        apiStyle: selectedProvider.apiStyle,
        name: selectedProvider.name
      })
      setConfig(res.config)
      setProviders(res.providers)
      onConfigChanged?.()
      onToast(t('providers.savedToast', { name: selectedProvider.name }))
    } catch (e: unknown) {
      onToast(t('providers.saveFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setSaving(false)
    }
  }

  const handleDetectModels = async () => {
    if (!selectedProvider) return
    const seq = ++detectSeqRef.current
    const id = selectedProvider.id
    const current = () => seq === detectSeqRef.current && id === providerIdRef.current
    setDetectingProviderId(id)
    try {
      const res = await window.api.detectOpenCodeModels({
        providerId: selectedProvider.id,
        apiKey: apiKeyInput,
        baseURL: baseURLInput || selectedProvider.defaultBaseURL,
        apiStyle: selectedProvider.apiStyle,
        isCustom: selectedProvider.isCustom
      })
      if (!current()) return
      setDetectResult(res)
      if (res.ok) {
        onToast(t('providers.detectDone', { name: selectedProvider.name, count: res.models.length }))
      } else {
        onToast(res.message)
      }
    } catch (e: unknown) {
      if (current()) onToast(t('providers.detectFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      if (seq === detectSeqRef.current) setDetectingProviderId(null)
    }
  }

  const handleRemoveProvider = async () => {
    if (!selectedProvider) return
    try {
      const res = await window.api.removeOpenCodeProvider(selectedProvider.id)
      setConfig(res.config)
      setProviders(res.providers)
      setDetectResult(null)
      onConfigChanged?.()
      onToast(t('providers.removedToast', { name: selectedProvider.name }))
    } catch (e: unknown) {
      onToast(t('providers.removeFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const handleSelectModel = async (
    fullModelId: string,
    source: 'both' | 'remote' | 'opencode',
    modelName?: string
  ) => {
    if (!selectedProvider) return
    try {
      // Ensure provider key is persisted if user hasn't clicked save yet
      if ((apiKeyInput.trim() || baseURLInput.trim()) && (apiKeyInput !== selectedProvider.apiKey || baseURLInput !== selectedProvider.baseURL)) {
        await window.api.saveOpenCodeProvider({
          id: selectedProvider.id,
          apiKey: apiKeyInput,
          baseURL: baseURLInput,
          isCustom: selectedProvider.isCustom,
          apiStyle: selectedProvider.apiStyle,
          name: selectedProvider.name
        })
      }
      const nextCfg = await window.api.setOpenCodeDefaultModel({
        fullModelId,
        registerCustom: selectedProvider.isCustom || source === 'remote',
        modelName
      })
      setConfig(nextCfg)
      const list = await window.api.listOpenCodeProviders()
      setProviders(list)
      onConfigChanged?.()
      onToast(t('providers.modelSwitched', { model: fullModelId }))
    } catch (e: unknown) {
      onToast(t('providers.switchModelFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalizedCustomId = customId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!normalizedCustomId) {
      onToast(t('providers.customIdRequired'))
      return
    }
    if (providers.some((p) => !p.isCustom && p.id.toLowerCase() === normalizedCustomId)) {
      onToast(t('providers.customIdDuplicate', { id: normalizedCustomId }))
      return
    }
    try {
      const res = await window.api.saveOpenCodeProvider({
        id: normalizedCustomId,
        name: customName || normalizedCustomId,
        apiStyle: customStyle,
        baseURL: customBaseURL,
        apiKey: customApiKey,
        isCustom: true
      })
      setConfig(res.config)
      setProviders(res.providers)
      setSelectedId(normalizedCustomId)
      setFilter('configured')
      setAddingCustom(false)
      setCustomId('')
      setCustomName('')
      setCustomBaseURL('')
      setCustomApiKey('')
      onConfigChanged?.()
      onToast(t('providers.customAdded', { id: normalizedCustomId }))
    } catch (err: unknown) {
      onToast(t('providers.addFailed', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  const handleToggleAutoApprove = async (checked: boolean) => {
    try {
      const nextCfg = await window.api.saveOpenCodeConfig({ autoApprove: checked })
      setConfig(nextCfg)
      onConfigChanged?.()
      onToast(checked ? t('providers.autoApproveOn') : t('providers.autoApproveOff'))
    } catch (e: unknown) {
      onToast(t('providers.saveFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const handleManualModelSave = async (val: string) => {
    const clean = val.trim()
    if (!clean) return
    if (!clean.includes('/')) {
      onToast(t('providers.modelFormatInvalid'))
      try {
        const cur = await window.api.readOpenCodeConfig()
        setConfig(cur)
      } catch {
        // ignore reload error
      }
      return
    }
    try {
      const nextCfg = await window.api.setOpenCodeDefaultModel({ fullModelId: clean })
      setConfig(nextCfg)
      onConfigChanged?.()
      onToast(t('providers.modelUpdated', { model: clean }))
    } catch (e: unknown) {
      onToast(t('providers.saveFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  return (
    <div className="space-y-4">
      {/* Default model & permission bar */}
      <div
        className="rounded-xl p-3.5 border flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <span className="text-xs font-medium shrink-0" style={{ color: 'var(--text-muted)' }}>
            {t('providers.currentDefaultModel')}
          </span>
          <input
            value={config?.model ?? ''}
            onChange={(e) => config && setConfig({ ...config, model: e.target.value })}
            onBlur={(e) => void handleManualModelSave(e.target.value)}
            placeholder={t('providers.modelPlaceholder')}
            className="flex-1 min-w-[220px] px-2.5 py-1 rounded-lg border text-xs mono"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-main)',
              color: 'var(--text-main)'
            }}
          />
        </div>

        <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
          <input
            type="checkbox"
            checked={Boolean(config?.autoApprove)}
            onChange={(e) => void handleToggleAutoApprove(e.target.checked)}
          />
          <span>{t('providers.autoApproveLabel')}</span>
        </label>
      </div>

      {/* Add custom relay inline form */}
      {addingCustom && (
        <form
          onSubmit={(e) => void handleCreateCustom(e)}
          className="rounded-xl p-4 border space-y-3"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--accent-blue)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
              {t('providers.customFormTitle')}
            </span>
            <button
              type="button"
              onClick={() => setAddingCustom(false)}
              className="text-xs hover:underline"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('common.cancel')}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div>
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                {t('providers.customIdLabel')}
              </label>
              <input
                required
                value={customId}
                onChange={(e) => setCustomId(e.target.value)}
                placeholder={t('providers.customIdPlaceholder')}
                className="w-full px-2.5 py-1.5 rounded-lg border mono"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              />
            </div>
            <div>
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                {t('providers.customNameLabel')}
              </label>
              <input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={t('providers.customNamePlaceholder')}
                className="w-full px-2.5 py-1.5 rounded-lg border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              />
            </div>
            <div>
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                {t('providers.apiStyleLabel')}
              </label>
              <select
                value={customStyle}
                onChange={(e) => setCustomStyle(e.target.value as OpenCodeApiStyle)}
                className="w-full px-2.5 py-1.5 rounded-lg border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              >
                <option value="openai">{t('providers.styleOpenAI')}</option>
                <option value="anthropic">{t('providers.styleAnthropic')}</option>
              </select>
            </div>
            <div>
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                {t('providers.baseUrlRequired')}
              </label>
              <input
                required
                value={customBaseURL}
                onChange={(e) => setCustomBaseURL(e.target.value)}
                placeholder="https://relay.example.com/v1"
                className="w-full px-2.5 py-1.5 rounded-lg border mono"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                API Key
              </label>
              <input
                type="password"
                value={customApiKey}
                onChange={(e) => setCustomApiKey(e.target.value)}
                placeholder="sk-..."
                className="w-full px-2.5 py-1.5 rounded-lg border mono"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {t('providers.createAndConfigure')}
            </button>
          </div>
        </form>
      )}

      {/* Split 2-column Provider Catalog & Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Built-in + Custom Providers */}
        <div
          className="lg:col-span-5 rounded-xl border flex flex-col overflow-hidden"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)', height: '470px' }}
        >
          <div className="p-3 border-b space-y-2.5" style={{ borderColor: 'var(--border-main)' }}>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-faint)' }}
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('providers.searchPlaceholder')}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-main)',
                  color: 'var(--text-main)'
                }}
              />
            </div>

            <div className="flex items-center gap-1.5 text-[11px]">
              {(
                [
                  { id: 'configured', label: t('providers.filter.configured', { count: configuredCount }) },
                  { id: 'popular', label: t('providers.filter.popular') },
                  { id: 'all', label: t('providers.filter.all', { count: providers.length }) }
                ] as const
              ).map((tab) => {
                const active = filter === tab.id && !query.trim()
                return (
                  <button
                    key={tab.id}
                    onClick={() => {
                      setQuery('')
                      setFilter(tab.id)
                    }}
                    className="px-2.5 py-1 rounded-md font-medium transition"
                    style={{
                      backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-surface)',
                      color: active ? 'var(--accent-blue)' : 'var(--text-muted)'
                    }}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredProviders.length === 0 ? (
              <div className="text-xs text-center py-8" style={{ color: 'var(--text-faint)' }}>
                {filter === 'configured' && !query.trim()
                  ? t('providers.emptyConfigured')
                  : t('providers.emptySearch')}
              </div>
            ) : (
              filteredProviders.map((p) => {
                const active = selectedProvider?.id === p.id
                return (
                  <button
                    key={p.id}
                    onClick={() => setSelectedId(p.id)}
                    className="w-full text-left px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2 transition"
                    style={{
                      borderColor: active ? 'var(--accent-blue)' : 'transparent',
                      backgroundColor: active ? 'var(--bg-surface)' : 'transparent'
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium truncate">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor: p.hasApiKey
                              ? 'var(--accent-green)'
                              : p.configured
                                ? 'var(--accent-amber)'
                                : 'var(--border-main)'
                          }}
                        />
                        <span className="truncate">{p.name}</span>
                        {p.isCustom && (
                          <span
                            className="text-[10px] px-1 rounded"
                            style={{
                              backgroundColor: 'var(--accent-blue-soft)',
                              color: 'var(--accent-blue)'
                            }}
                          >
                            {t('providers.customBadge')}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] mono truncate pl-3.5" style={{ color: 'var(--text-faint)' }}>
                        {t('providers.modelCount', { id: p.id, count: p.modelCount })}
                      </div>
                    </div>
                    {p.hasApiKey && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: 'var(--accent-green-soft)',
                          color: 'var(--accent-green)'
                        }}
                      >
                        {t('providers.keyFilled')}
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>

          <div className="p-2.5 border-t" style={{ borderColor: 'var(--border-main)' }}>
            <button
              onClick={() => setAddingCustom(true)}
              className="w-full py-1.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-85"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-main)',
                color: 'var(--text-main)'
              }}
            >
              <Plus className="w-3.5 h-3.5" /> {t('providers.addCustomBtn')}
            </button>
          </div>
        </div>

        {/* Right: Selected Provider Config & Model Detector */}
        <div
          className="lg:col-span-7 rounded-xl border p-4 flex flex-col gap-3.5 overflow-hidden"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)', height: '470px' }}
        >
          {selectedProvider ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b" style={{ borderColor: 'var(--border-main)' }}>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="font-semibold text-[14px] truncate">{selectedProvider.name}</h4>
                    <span
                      className="mono text-[11px] px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                    >
                      {selectedProvider.id}
                    </span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded uppercase"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-faint)' }}
                    >
                      {selectedProvider.apiStyle}
                    </span>
                  </div>
                  <div className="text-[11px] mono truncate mt-0.5" style={{ color: 'var(--text-faint)' }}>
                    {t('providers.defaultEndpoint', {
                      url: selectedProvider.defaultBaseURL || t('providers.autoRoutedEndpoint')
                    })}
                  </div>
                </div>
                {selectedProvider.configured && (
                  <button
                    onClick={() => void handleRemoveProvider()}
                    className="px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1 hover:opacity-85"
                    style={{ borderColor: 'var(--border-main)', color: 'var(--accent-red)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {t('providers.removeConfigBtn')}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                    API Key
                  </label>
                  <div className="relative">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={
                        selectedProvider.env[0]
                          ? t('providers.keyEnvPlaceholder', { env: selectedProvider.env[0] })
                          : 'sk-...'
                      }
                      className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border mono"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-main)',
                        color: 'var(--text-main)'
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey(!showKey)}
                      className="absolute right-2 top-1/2 -translate-y-1/2"
                      style={{ color: 'var(--text-faint)' }}
                      title={showKey ? t('providers.hideKey') : t('providers.showKey')}
                    >
                      {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                    {t('providers.baseUrlLabel', {
                      hint: selectedProvider.isCustom
                        ? t('providers.baseUrlHintRequired')
                        : t('providers.baseUrlHintOptional')
                    })}
                  </label>
                  <input
                    value={baseURLInput}
                    onChange={(e) => setBaseURLInput(e.target.value)}
                    placeholder={selectedProvider.defaultBaseURL || 'https://...'}
                    className="w-full px-2.5 py-1.5 rounded-lg border mono"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-main)',
                      color: 'var(--text-main)'
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  disabled={saving}
                  onClick={() => void handleSaveProvider()}
                  className="px-3.5 py-1.5 rounded-lg text-white font-medium flex items-center gap-1.5 disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  <Save className="w-3.5 h-3.5" /> {saving ? t('common.saving') : t('providers.saveConfigBtn')}
                </button>
                <button
                  disabled={detecting}
                  onClick={() => void handleDetectModels()}
                  className="px-3.5 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 disabled:opacity-60 hover:opacity-85"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-main)',
                    color: 'var(--text-main)'
                  }}
                >
                  {detecting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Radar className="w-3.5 h-3.5" />
                  )}
                  {detecting ? t('providers.detectingBtn') : t('providers.detectBtn')}
                </button>
              </div>

              {/* Detection banner */}
              {detectResult && detectResult.providerId === selectedProvider.id && (
                <div
                  className="px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2"
                  style={{
                    borderColor:
                      detectResult.probeStatus === 'verified'
                        ? 'var(--accent-green)'
                        : detectResult.probeStatus === 'auth_failed'
                          ? 'var(--accent-red)'
                          : 'var(--accent-amber)',
                    backgroundColor:
                      detectResult.probeStatus === 'verified'
                        ? 'var(--accent-green-soft)'
                        : detectResult.probeStatus === 'auth_failed'
                          ? 'var(--accent-red-soft)'
                          : 'var(--accent-amber-soft)',
                    color:
                      detectResult.probeStatus === 'verified'
                        ? 'var(--accent-green)'
                        : detectResult.probeStatus === 'auth_failed'
                          ? 'var(--accent-red)'
                          : 'var(--accent-amber)'
                  }}
                >
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    {detectResult.probeStatus === 'verified' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span className="truncate">{detectResult.message}</span>
                  </span>
                  <span className="mono text-[11px] shrink-0">{detectResult.latencyMs}ms</span>
                </div>
              )}

              {/* Models List */}
              <div className="flex-1 min-h-0 flex flex-col border rounded-lg overflow-hidden" style={{ borderColor: 'var(--border-main)' }}>
                <div
                  className="px-3 py-2 border-b flex items-center justify-between gap-2"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                >
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    {detectResult && detectResult.providerId === selectedProvider.id
                      ? t('providers.detectedModelsHeader', { count: displayedModels.length })
                      : t('providers.featuredModelsHeader', { count: displayedModels.length })}
                  </span>
                  <input
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                    placeholder={t('providers.filterModelsPlaceholder')}
                    className="px-2 py-0.5 rounded border text-[11px] w-36"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-main)',
                      color: 'var(--text-main)'
                    }}
                  />
                </div>

                <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
                  {displayedModels.length === 0 ? (
                    <div className="text-xs text-center py-6" style={{ color: 'var(--text-faint)' }}>
                      {t('providers.noModelsHint')}
                    </div>
                  ) : (
                    displayedModels.map((m) => {
                      const isCurrent = config?.model === m.fullId
                      return (
                        <div
                          key={m.fullId}
                          className="px-2.5 py-1.5 rounded-md flex items-center justify-between gap-2 text-xs hover:opacity-90"
                          style={{
                            backgroundColor: isCurrent ? 'var(--accent-blue-soft)' : 'transparent'
                          }}
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="mono truncate font-medium">{m.id}</span>
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                              style={{
                                backgroundColor:
                                  m.source === 'both'
                                    ? 'var(--accent-green-soft)'
                                    : m.source === 'remote'
                                      ? 'var(--accent-blue-soft)'
                                      : 'var(--bg-subtle)',
                                color:
                                  m.source === 'both'
                                    ? 'var(--accent-green)'
                                    : m.source === 'remote'
                                      ? 'var(--accent-blue)'
                                      : 'var(--text-faint)'
                              }}
                            >
                              {m.source === 'both'
                                ? t('providers.source.both')
                                : m.source === 'remote'
                                  ? t('providers.source.remote')
                                  : t('providers.source.opencode')}
                            </span>
                          </div>
                          <button
                            onClick={() => void handleSelectModel(m.fullId, m.source, m.name)}
                            className="px-2 py-0.5 rounded text-[11px] font-medium shrink-0 flex items-center gap-1"
                            style={{
                              backgroundColor: isCurrent ? 'var(--accent-blue)' : 'var(--bg-subtle)',
                              color: isCurrent ? '#ffffff' : 'var(--text-main)'
                            }}
                          >
                            {isCurrent ? (
                              <>
                                <Check className="w-3 h-3" /> {t('providers.isDefaultBtn')}
                              </>
                            ) : (
                              t('providers.setDefaultBtn')
                            )}
                          </button>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="text-xs text-center py-12" style={{ color: 'var(--text-faint)' }}>
              {t('providers.loadingCatalog')}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
