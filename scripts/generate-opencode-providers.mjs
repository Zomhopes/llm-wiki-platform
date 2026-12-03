import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const snapshotPath = path.join(
  repoRoot,
  'opencode-dev',
  'packages',
  'core',
  'src',
  'models-dev',
  'snapshot.txt'
)
const outPath = path.join(repoRoot, 'src', 'main', 'data', 'opencode-providers.json')

const EXCLUDED_IDS = new Set([
  'openai-codex',
  'openai-chatgpt',
  'azure-cognitive-services',
  'google-vertex-anthropic'
])

const POPULAR_ORDER = [
  'opencode',
  'opencode-go',
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'openrouter',
  'alibaba-cn',
  'volcengine',
  'moonshotai-cn',
  'zhipuai',
  'zai',
  'minimax-cn',
  'siliconflow',
  'xai',
  'groq',
  'mistral',
  'lmstudio',
  'togetherai',
  'fireworks-ai',
  'perplexity',
  'vercel'
]

const SEARCH_ALIASES = {
  opencode: ['官方', 'zen', '内置'],
  'opencode-go': ['官方', 'go'],
  openai: ['gpt', 'chatgpt', 'o1', 'o3', 'o4'],
  anthropic: ['claude', '克劳德'],
  google: ['gemini', '谷歌'],
  deepseek: ['深度求索', 'ds'],
  openrouter: ['聚合', '路由', 'or'],
  'alibaba-cn': ['阿里', '通义', '千问', 'qwen', 'dashscope', '百炼'],
  alibaba: ['阿里', 'qwen', 'dashscope', '国际'],
  volcengine: ['火山', '豆包', '字节', 'ark'],
  'moonshotai-cn': ['月之暗面', 'kimi', '月暗'],
  moonshotai: ['kimi', '月之暗面'],
  zhipuai: ['智谱', 'glm', '清言'],
  'zhipuai-coding-plan': ['智谱', 'glm', 'coding'],
  zai: ['智谱', 'glm'],
  'zai-coding-plan': ['智谱', 'glm', 'coding'],
  'minimax-cn': ['稀宇', '海螺', 'minimax'],
  minimax: ['稀宇', '海螺'],
  siliconflow: ['硅基流动', '硅基'],
  'siliconflow-cn': ['硅基流动', '硅基'],
  xai: ['grok', '马斯克'],
  groq: ['llama'],
  mistral: ['mixtral'],
  lmstudio: ['本地', 'local', 'lm'],
  ollama: ['本地', 'local'],
  perplexity: ['sonar', '搜索'],
  vercel: ['gateway', '网关']
}

const PROTO_PRIORITY = ['chat-completions', 'responses', 'messages', 'generate-content']

function resolveProviderEndpoint(provider) {
  const models = Object.values(provider.models || {})
  let chosenProto = ''
  let chosenBaseURL = ''

  if (provider.id === 'google') {
    for (const m of models) {
      if (m?.status === 'deprecated') continue
      const gen = m?.api?.['generate-content']
      if (gen?.base_url) {
        return { defaultBaseURL: String(gen.base_url).replace(/\/+$/, ''), apiStyle: 'google' }
      }
    }
  }

  for (const proto of PROTO_PRIORITY) {
    for (const m of models) {
      if (!m || m.status === 'deprecated') continue
      if ((m.type || 'chat') !== 'chat') continue
      const api = m.api && m.api[proto]
      if (api && api.base_url) {
        chosenProto = proto
        chosenBaseURL = String(api.base_url)
        break
      }
    }
    if (chosenBaseURL) break
  }

  if (!chosenBaseURL) {
    for (const m of models) {
      if (!m || !m.api) continue
      for (const [proto, api] of Object.entries(m.api)) {
        if (api && api.base_url) {
          chosenProto = proto
          chosenBaseURL = String(api.base_url)
          break
        }
      }
      if (chosenBaseURL) break
    }
  }

  let apiStyle = 'openai'
  if (provider.id === 'anthropic' || chosenProto === 'messages') {
    apiStyle = 'anthropic'
  } else if (chosenProto === 'generate-content' && !chosenBaseURL.includes('/openai')) {
    apiStyle = 'google'
  }

  return {
    defaultBaseURL: chosenBaseURL.replace(/\/+$/, ''),
    apiStyle
  }
}

function main() {
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`Snapshot file not found: ${snapshotPath}`)
  }
  const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'))
  const popularIndex = new Map(POPULAR_ORDER.map((id, idx) => [id, idx]))

  const list = Object.values(raw)
    .filter((p) => p && p.id && !EXCLUDED_IDS.has(p.id))
    .map((p) => {
      const models = Object.values(p.models || {})
      const activeChatModels = models.filter(
        (m) => m && m.status !== 'deprecated' && (m.type || 'chat') === 'chat' && m.id
      )
      const featuredModels = (activeChatModels.length > 0 ? activeChatModels : models)
        .filter((m) => m && m.id)
        .slice(0, 8)
        .map((m) => String(m.id))

      const { defaultBaseURL, apiStyle } = resolveProviderEndpoint(p)
      const rank = popularIndex.has(p.id) ? popularIndex.get(p.id) : null

      return {
        id: String(p.id),
        name: String(p.name || p.id),
        env: Array.isArray(p.env) ? p.env.map(String) : [],
        defaultBaseURL,
        apiStyle,
        modelCount: activeChatModels.length || models.length,
        popularRank: rank,
        searchAliases: SEARCH_ALIASES[p.id] || [],
        featuredModels
      }
    })
    .sort((a, b) => {
      if (a.popularRank !== null && b.popularRank !== null) return a.popularRank - b.popularRank
      if (a.popularRank !== null) return -1
      if (b.popularRank !== null) return 1
      return a.name.localeCompare(b.name)
    })

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(list), 'utf-8')
  const bytes = fs.statSync(outPath).size
  console.log(`Generated ${list.length} OpenCode providers -> ${path.relative(repoRoot, outPath)} (${Math.round(bytes / 1024)} KB)`)
}

main()
