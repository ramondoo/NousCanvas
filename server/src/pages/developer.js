// Public developer documentation page (/developer).
// Everything here mirrors the real HTTP API in server/src/routes/*: request
// fields, response shapes, error codes and limits are taken directly from the
// implementation and the sample payloads come from a real run against the app.
import { renderPublicShell, escapeHtml as esc } from './features.js';

const UI = {
  zh: {
    htmlLang: 'zh-CN',
    title: '开发者 API 文档 — Nous Canvas',
    description: 'Nous Canvas 开发者 API：基于 HTTP 与 JSON 的文档、节点、快照与上传接口，包含会话鉴权、真实的请求/响应示例、错误码与资源限制。',
    kicker: 'Developers',
    h1: '开发者 API',
    lead: 'Nous Canvas 提供基于 HTTP + JSON 的接口：可以整篇读写文档、按节点增删改（含文本、帖子、标签、引用与移动）、管理快照与上传图片。鉴权沿用账号会话 Cookie 与文档成员权限；写入与编辑器共用同一条校验、持久化与实时广播路径。',
    crumbHome: '首页',
    crumbDev: '开发者',
    ctaFeatures: '查看 API 功能介绍',
    ctaTry: '先试用 2 小时',
    ctaHome: '返回首页',
    factsBase: '基础地址',
    factsBaseVal: 'http(s)://<你的域名>（默认 http://localhost:8787）',
    factsFormat: '数据格式',
    factsFormatVal: 'JSON · UTF-8（Content-Type: application/json）',
    factsAuth: '鉴权方式',
    factsAuthVal: '会话 Cookie nouscanvas_session（HttpOnly · SameSite=Lax）',
    factsAccess: '访问控制',
    factsAccessVal: '需登录，且是目标文档成员（owner / editor）',
    quickTitle: '快速开始',
    quickLead: '下面四段命令来自对本应用实例的真实调用，返回的 JSON 即实际响应内容。',
    step1Title: '登录并保存会话 Cookie',
    step1Text: '调用登录接口，curl 通过 -c cookies.txt 保存 HttpOnly 会话 Cookie，后续请求用 -b 携带。邮箱验证开启且账号未验证时仍会返回会话但部分操作受限；第三方登录账号没有密码时返回 409 use_third_party。',
    step1Res: '实际响应：',
    step2Title: '创建或选择一个文档',
    step2Text: 'POST /api/documents 创建文档并返回 document.id；后续的 :docId 即为该 id。响应里的 documents 是当前账号的全部文档。',
    step3Title: '新增一个节点',
    step3Text: '节点级接口只需要 parentId（这里是根节点 root）；text、id、post、tags、refs、collapsed 与 index 均可选。成功返回 201 与完整节点对象。',
    step4Title: '读取文档内容',
    step4Text: 'GET /api/documents/:docId/content 返回当前投影（优先内存中的 Y.Doc），包含 content、revision、updatedAt、schemaVersion、title 与当前用户的 role。',
    step4Res: '实际响应：',
    modelTitle: '文档数据结构',
    modelLead: 'GET /content 返回的与 PUT /content 接受的 content 是同一份树结构：rootId 指定根节点，nodes 以节点 id 为键。',
    modelFields: [
      ['id', '节点 id；新节点可省略由服务端生成 n_ 开头的 id，也可在 POST 时指定自定义 id（如 n1）。'],
      ['parentId', '父节点 id；根节点为 null，创建节点时必填。'],
      ['text', '节点标题（纯文本）。'],
      ['post', '节点帖子/笔记内容，Markdown 文本，在编辑器中由富文本编辑器打开。'],
      ['tags', '可选标签数组；也可传逗号分隔字符串，服务端会去重。'],
      ['children', '拥有的子节点 id 数组（控制层级与顺序）；根节点不可移动、不可删除。'],
      ['refs', '引用边：引用已有节点 id 的 DAG，不会改变 parentId；禁止自引用与成环。'],
      ['collapsed', '是否折叠该节点的子分支（布尔）。']
    ],
    endpointsTitle: '接口一览',
    endpointsLead: '所有 /api/documents/:docId/* 接口都要求登录且为文档成员；标注「所有者」的接口还需要 owner 角色。未登录返回 401，非成员返回 403。',
    errorsTitle: '错误格式与状态码',
    errorsLead: '错误响应使用 JSON，节点级接口固定返回 { error, code }，便于脚本按 code 分支处理。429 响应带 Retry-After 头（秒）。',
    errorSampleTitle: '真实错误示例：',
    statusTitle: '常见状态码',
    limitsTitle: '资源限制与限流',
    limitsLead: '以下数值与 server/src/config.js、限流中间件一致：',
    concurrencyTitle: '并发语义与实时同步',
    concurrencyP: '节点级与内容级写入都复用 saveDocumentContent：先取当前文档投影，校验后写入数据库 revision，再同步服务器 Y.Doc 并通过 WebSocket 广播 yjs-update 与 doc 事件。在线编辑器无需刷新即可看到 API 写入的结果。',
    concurrencyList: [
      '读-改-写（last-write-wins）：与编辑器同时修改同一节点时后写覆盖；目前没有 ETag / If-Match 条件写，也没有批量原子事务。',
      '可选请求头 X-Client-Id / X-Conn-Id 会透传到广播，让同时持有 WebSocket 的调用方抑制自己的回声。',
      'PUT /content 必须提交合法的整份 content（rootId + 节点表），超过 8 MiB 返回 413；节点级接口不需要整篇覆盖。',
      '快照恢复（restore）会用旧快照覆盖当前工作区并同步给所有在线协作者，调用前建议先创建当前快照。'
    ],
    tableMethod: '方法',
    tablePath: '路径',
    tableDesc: '说明',
    relatedTitle: '相关页面',
    relatedApi: 'API 功能介绍',
    relatedRefs: '引用节点特性',
    relatedFeatures: '全部功能'
  },
  en: {
    htmlLang: 'en',
    title: 'Developer API — Nous Canvas',
    description: 'Nous Canvas developer API: HTTP + JSON endpoints for documents, nodes, snapshots and uploads, with session auth, real request/response samples, error codes and limits.',
    kicker: 'Developers',
    h1: 'Developer API',
    lead: 'Nous Canvas exposes HTTP + JSON endpoints to read or replace a whole document, add, edit, move and delete individual nodes (text, notes, tags, references), manage snapshots and upload images. Authentication reuses the account session cookie and document membership; writes share the same validation, persistence and live broadcast path as the editor.',
    crumbHome: 'Home',
    crumbDev: 'Developers',
    ctaFeatures: 'API feature overview',
    ctaTry: 'Try free for 2 hours',
    ctaHome: 'Back to home',
    factsBase: 'Base URL',
    factsBaseVal: 'http(s)://<your-host> (default http://localhost:8787)',
    factsFormat: 'Format',
    factsFormatVal: 'JSON · UTF-8 (Content-Type: application/json)',
    factsAuth: 'Authentication',
    factsAuthVal: 'Session cookie nouscanvas_session (HttpOnly · SameSite=Lax)',
    factsAccess: 'Access control',
    factsAccessVal: 'Signed-in document member (owner / editor)',
    quickTitle: 'Quick start',
    quickLead: 'The commands below were run against a real instance of this app; the JSON shown is the actual response.',
    step1Title: 'Sign in and save the session cookie',
    step1Text: 'Call the login endpoint; curl stores the HttpOnly session cookie with -c cookies.txt and sends it back with -b. When email verification is on and the account is unverified, a session is still issued but some actions stay restricted; third-party-only accounts return 409 use_third_party.',
    step1Res: 'Actual response:',
    step2Title: 'Create or pick a document',
    step2Text: 'POST /api/documents creates a document and returns document.id, which becomes :docId in later calls. The documents array lists every document of the account.',
    step3Title: 'Add a node',
    step3Text: 'The node endpoint only requires parentId (here the root node root); text, id, post, tags, refs, collapsed and index are optional. Success returns 201 with the full node object.',
    step4Title: 'Read document content',
    step4Text: 'GET /api/documents/:docId/content returns the current projection (preferring the in-memory Y.Doc): content, revision, updatedAt, schemaVersion, title and the caller role.',
    step4Res: 'Actual response:',
    modelTitle: 'Document data model',
    modelLead: 'The content returned by GET /content and accepted by PUT /content is the same tree: rootId names the root node and nodes is keyed by node id.',
    modelFields: [
      ['id', 'Node id; new nodes may omit it and receive an n_ id, or pass a custom id (e.g. n1) on POST.'],
      ['parentId', 'Parent node id; null for the root, required when creating a node.'],
      ['text', 'Node title (plain text).'],
      ['post', 'Node note/post body as Markdown, opened in the rich text editor.'],
      ['tags', 'Optional array of tags; a comma-separated string is also accepted and deduplicated.'],
      ['children', 'Owned child ids (hierarchy and order); the root cannot be moved or deleted.'],
      ['refs', 'Reference edges to existing node ids (a DAG); they never change parentId, and self/cyclic references are rejected.'],
      ['collapsed', 'Whether the node’s child branch is collapsed (boolean).']
    ],
    endpointsTitle: 'Endpoints',
    endpointsLead: 'Every /api/documents/:docId/* endpoint requires a signed-in document member; endpoints marked “owner” also require the owner role. Missing session → 401, non-member → 403.',
    errorsTitle: 'Errors and status codes',
    errorsLead: 'Errors are JSON; node endpoints always return { error, code } so scripts can branch on code. 429 responses include a Retry-After header in seconds.',
    errorSampleTitle: 'Real error samples:',
    statusTitle: 'Common status codes',
    limitsTitle: 'Limits and rate limits',
    limitsLead: 'These values match server/src/config.js and the rate-limit middleware:',
    concurrencyTitle: 'Concurrency and realtime sync',
    concurrencyP: 'Both node-level and content-level writes reuse saveDocumentContent: read the current projection, validate, bump the document revision, mirror the change into the room Y.Doc and broadcast yjs-update plus doc events over WebSocket. Online editors see API writes without refreshing.',
    concurrencyList: [
      'Read-modify-write (last-write-wins): concurrent edits to the same node from the editor and HTTP overwrite each other; there is no ETag / If-Match conditional write or atomic batch transaction yet.',
      'Optional X-Client-Id / X-Conn-Id headers are forwarded to broadcasts so callers that also hold a WebSocket can suppress their own echo.',
      'PUT /content expects a valid full content object (rootId + node table) and returns 413 above 8 MiB; node endpoints avoid replacing the whole document.',
      'Snapshot restore overwrites the working copy and syncs to all online collaborators — save a snapshot of the current version first.'
    ],
    tableMethod: 'Method',
    tablePath: 'Path',
    tableDesc: 'Description',
    relatedTitle: 'Related pages',
    relatedApi: 'API feature overview',
    relatedRefs: 'Reference nodes feature',
    relatedFeatures: 'All features'
  }
};

// Verbatim request/response pairs captured from a real run against this app.
const CODE = {
  login: String.raw`BASE=http://localhost:8787
curl -c cookies.txt -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"dev@example.com","password":"password123"}'`,
  loginRes: String.raw`{"user":{"id":"u_df91bc3310086f305aeb8500","email":"dev@example.com","username":"dev","role":"verified","isGuest":false,"isAdmin":false,"isVerified":true,"expiresAt":null},"documents":[{"id":"d_56a3b402ad9d7f317d637aa6","title":"My Nous","ownerId":"u_df91bc3310086f305aeb8500","revision":1,"updatedAt":1797518577260,"role":"owner"}],"guest":null}`,
  createDoc: String.raw`curl -s -b cookies.txt -X POST $BASE/api/documents \
  -H 'Content-Type: application/json' \
  -d '{"title":"Release plan"}'`,
  createDocRes: String.raw`{"document":{"id":"d_9ee36681646bf1615bf7dd7d","title":"Release plan","revision":1,"updatedAt":1797518577295,"role":"owner"},"documents":[{"id":"d_9ee36681646bf1615bf7dd7d","title":"Release plan","ownerId":"u_df91bc3310086f305aeb8500","revision":1,"updatedAt":1797518577295,"role":"owner"},{"id":"d_56a3b402ad9d7f317d637aa6","title":"My Nous","ownerId":"u_df91bc3310086f305aeb8500","revision":1,"updatedAt":1797518577260,"role":"owner"}]}`,
  addNode: String.raw`DOC=d_9ee36681646bf1615bf7dd7d
curl -b cookies.txt -X POST \
  $BASE/api/documents/$DOC/nodes \
  -H 'Content-Type: application/json' \
  -d '{"id":"n1","parentId":"root","text":"Requirements","tags":["api"]}'`,
  addNodeRes: String.raw`{"ok":true,"node":{"id":"n1","parentId":"root","text":"Requirements","post":"","tags":["api"],"children":[],"refs":[],"collapsed":false},"revision":2,"updatedAt":1797518577298}`,
  getContent: String.raw`curl -b cookies.txt $BASE/api/documents/$DOC/content`,
  getContentRes: String.raw`{"schemaVersion":1,"revision":2,"updatedAt":1797518577298,"content":{"rootId":"root","nodes":{"root":{"id":"root","parentId":null,"text":"Release plan","children":["n1"],"refs":[],"collapsed":false,"post":""},"n1":{"id":"n1","parentId":"root","text":"Requirements","post":"","tags":["api"],"children":[],"refs":[],"collapsed":false}}},"docId":"d_9ee36681646bf1615bf7dd7d","title":"Release plan","role":"owner"}`,
  model: String.raw`{
  "rootId": "root",
  "nodes": {
    "root": {
      "id": "root", "parentId": null, "text": "Release plan",
      "children": ["n1"], "refs": [], "collapsed": false, "post": ""
    },
    "n1": {
      "id": "n1", "parentId": "root", "text": "Requirements",
      "post": "## Notes\n\nDetails here", "tags": ["api"],
      "children": [], "refs": [], "collapsed": false
    }
  }
}`,
  errors: String.raw`400 {"error":"invalid parentId","code":"invalid_parent"}
404 {"error":"node not found","code":"node_not_found"}
409 {"error":"node id already exists","code":"duplicate_id"}
413 {"error":"document too large"}`,
  patchNode: String.raw`curl -b cookies.txt -X PATCH \
  $BASE/api/documents/$DOC/nodes/n1 \
  -H 'Content-Type: application/json' \
  -d '{"text":"Requirements v2","post":"## Notes\n\nDetails here"}'`,
  patchNodeRes: String.raw`{"ok":true,"node":{"id":"n1","parentId":"root","text":"Requirements v2","post":"## Notes\n\nDetails here","tags":["api"],"children":[],"refs":[],"collapsed":false},"revision":3,"updatedAt":1797518577302}`,
  deleteNodeRes: String.raw`{"ok":true,"deleted":["n1"],"revision":4,"updatedAt":1797518577306}`,
  putContentRes: String.raw`{"ok":true,"revision":5,"updatedAt":1797518577308}`,
  snapshotRes: String.raw`{"id":"s_1_19141449","seq":1,"parentId":null,"hash":"19141449abd5","message":"before review","authorId":"u_df91bc3310086f305aeb8500","authorName":"dev","createdAt":1797518577304,"revision":3,"stats":{"nodes":2,"posts":1,"added":0,"removed":0,"changed":0}}`
};

const ENDPOINTS = [
  {
    title: { zh: '账号与登录', en: 'Account and session' },
    rows: [
      { m: 'POST', p: '/api/auth/register', zh: 'Body { email, username（2–32 字符）, password（8–200）, passwordConfirm, lang? }。成功返回 { ok, verification_required, user, documents, guest }；开启邮箱验证时返回 verification_required: true。邮箱或用户名已存在返回 409。', en: 'Body { email, username (2–32 chars), password (8–200), passwordConfirm, lang? }. Returns { ok, verification_required, user, documents, guest }; with email verification on it returns verification_required: true. Existing email or username → 409.' },
      { m: 'POST', p: '/api/auth/login', zh: 'Body { email, password }。成功设置 HttpOnly 会话 Cookie，返回 { user, documents, guest }；错误密码 401；仅第三方登录的账号返回 409 use_third_party。', en: 'Body { email, password }. Sets the HttpOnly session cookie and returns { user, documents, guest }; wrong password → 401; third-party-only accounts → 409 use_third_party.' },
      { m: 'GET', p: '/api/auth/me', zh: '返回当前登录用户、可访问文档列表与访客信息（未登录 401）。', en: 'Returns the signed-in user, accessible documents and guest metadata (401 when signed out).' },
      { m: 'POST', p: '/api/auth/logout', zh: '删除当前会话并清除 Cookie，返回 { ok: true }。', en: 'Deletes the current session and clears the cookie; returns { ok: true }.' }
    ]
  },
  {
    title: { zh: '文档', en: 'Documents' },
    rows: [
      { m: 'GET', p: '/api/documents', zh: '列出当前账号作为成员的文档：{ documents: [{ id, title, ownerId, revision, updatedAt, role }] }。', en: 'Lists documents the account belongs to: { documents: [{ id, title, ownerId, revision, updatedAt, role }] }.' },
      { m: 'POST', p: '/api/documents', zh: 'Body { title }（≤120 字）。创建空白文档并返回 { document: { id, title, revision, updatedAt, role }, documents }。', en: 'Body { title } (≤120 chars). Creates an empty document and returns { document: { id, title, revision, updatedAt, role }, documents }.' },
      { m: 'PATCH', p: '/api/documents/:docId', zh: '所有者：Body { title } 修改文档标题，返回 { ok, id, title }。', en: 'Owner: Body { title } renames the document; returns { ok, id, title }.' },
      { m: 'DELETE', p: '/api/documents/:docId', zh: '所有者：删除文档及其快照、成员、邀请与上传文件，返回 { ok, id, documents }。', en: 'Owner: deletes the document with its snapshots, members, invites and uploads; returns { ok, id, documents }.' },
      { m: 'GET', p: '/api/documents/:docId/content', zh: '读取文档内容：{ schemaVersion, revision, updatedAt, content: { rootId, nodes }, docId, title, role }。', en: 'Reads document content: { schemaVersion, revision, updatedAt, content: { rootId, nodes }, docId, title, role }.' },
      { m: 'PUT', p: '/api/documents/:docId/content', zh: 'Body { content, schemaVersion? } 整篇替换；需合法 rootId + nodes，返回 { ok, revision, updatedAt }。超过 8 MiB → 413。可选头 X-Client-Id / X-Conn-Id。', en: 'Body { content, schemaVersion? } replaces the whole document; requires a valid rootId + nodes and returns { ok, revision, updatedAt }. Above 8 MiB → 413. Optional headers X-Client-Id / X-Conn-Id.' },
      { m: 'GET', p: '/api/documents/:docId/members', zh: '返回 { members: [{ id, username, role, createdAt, email（仅所有者可见，编辑者为 null） }], invites（仅所有者可见）, role }。', en: 'Returns { members: [{ id, username, role, createdAt, email (owner-only, null for editors) }], invites (owner-only), role }.' },
      { m: 'POST', p: '/api/documents/:docId/invites', zh: '所有者：Body { email, lang? }。已有账号直接加入并返回 { ok, status: "added", member }；未注册则创建邀请并发送邮件，返回 { ok, status: "invited", email, invitePath, emailSent }（开发环境可能含 devInviteUrl）。', en: 'Owner: Body { email, lang? }. Existing accounts are added immediately ({ ok, status: "added", member }); new addresses get an invite email and return { ok, status: "invited", email, invitePath, emailSent } (dev may include devInviteUrl).' }
    ]
  },
  {
    title: { zh: '节点', en: 'Nodes' },
    rows: [
      { m: 'POST', p: '/api/documents/:docId/nodes', zh: '新增子节点（201）。Body { parentId, text, id?, post?, tags?, refs?, collapsed?, index? }，返回 { ok, node, revision, updatedAt }。', en: 'Adds a child node (201). Body { parentId, text, id?, post?, tags?, refs?, collapsed?, index? }; returns { ok, node, revision, updatedAt }.' },
      { m: 'PATCH', p: '/api/documents/:docId/nodes/:nodeId', zh: '修改字段与/或移动：Body 任意子集 { text, post, tags, refs, collapsed, parentId, index }，返回 { ok, node, revision, updatedAt }。', en: 'Updates fields and/or moves the node: any subset of { text, post, tags, refs, collapsed, parentId, index }; returns { ok, node, revision, updatedAt }.' },
      { m: 'DELETE', p: '/api/documents/:docId/nodes/:nodeId', zh: '删除节点及其子树（只沿 children 递归，refs 不拥有节点），并从剩余节点清理引用；返回 { ok, deleted: [...], revision, updatedAt }。根节点不可删除。', en: 'Deletes the node and its subtree (recursing along children only; refs do not own nodes) and cleans up references; returns { ok, deleted: [...], revision, updatedAt }. The root cannot be deleted.' }
    ]
  },
  {
    title: { zh: '快照与历史', en: 'Snapshots' },
    rows: [
      { m: 'POST', p: '/api/documents/:docId/snapshots', zh: 'Body { message }（≤200 字）抓取当前工作区生成快照，返回快照元信息（id、seq、hash、message、revision、stats 等）。每文档最多 500 个。', en: 'Body { message } (≤200 chars) captures the working copy as a snapshot and returns its metadata (id, seq, hash, message, revision, stats…). Up to 500 per document.' },
      { m: 'GET', p: '/api/documents/:docId/snapshots?limit=50&before=<seq>', zh: '分页列出快照（limit 1–200，默认 50；before 为 seq 游标），返回 { snapshots }。', en: 'Paginated snapshot list (limit 1–200, default 50; before is the seq cursor); returns { snapshots }.' },
      { m: 'GET', p: '/api/documents/:docId/snapshots/:id', zh: '返回单个快照的元信息与完整文档快照。', en: 'Returns metadata plus the full captured document for one snapshot.' },
      { m: 'POST', p: '/api/documents/:docId/snapshots/:id/restore', zh: '用快照覆盖当前工作区并同步给所有在线协作者（不新增快照）。', en: 'Overwrites the working copy with the snapshot and syncs to all online collaborators (does not create a new snapshot).' }
    ]
  },
  {
    title: { zh: '上传、AI 与系统', en: 'Uploads, AI and system' },
    rows: [
      { m: 'POST', p: '/api/documents/:docId/upload', zh: 'Body { name, dataUrl } 上传图片（PNG/JPEG/GIF/WebP/SVG，≤10 MB，按魔数校验），返回 { url, id }；试用沙盒返回 403 guest_restricted。', en: 'Body { name, dataUrl } uploads an image (PNG/JPEG/GIF/WebP/SVG, ≤10 MB, validated by magic bytes) and returns { url, id }; the trial sandbox gets 403 guest_restricted.' },
      { m: 'GET', p: '/uploads/:file', zh: '读取已上传图片；需要登录且是该图片所属文档的成员。', en: 'Serves an uploaded image; requires a signed-in member of the document that owns it.' },
      { m: 'POST', p: '/api/ai/summary · /report · /mindmap · /edit', zh: 'AI 接口（需登录，沙盒默认禁用，30 次/5 分钟/账号）。summary / report / mindmap 在无可用 AI 时回退本地规则；edit 无兜底，失败返回 502。', en: 'AI endpoints (signed-in; disabled for the sandbox by default; 30 calls / 5 min per account). summary / report / mindmap fall back to local rules without AI; edit has no fallback and returns 502 on failure.' },
      { m: 'GET', p: '/api/health · /api/ready', zh: '存活探针（不碰依赖）与就绪探针（DB 读写、uploads 可写、磁盘余量、web 资源；异常返回 503）。', en: 'Liveness probe (no dependencies) and readiness probe (DB read/write, writable uploads, disk space, web assets; 503 when unhealthy).' }
    ]
  }
];

const STATUS_ROWS = [
  { code: '400', zh: '请求体或字段不合法：invalid_parent、invalid_text、invalid_post、invalid_tags、invalid_refs、invalid_index、invalid_id、unknown_field、ref_cycle、invalid document 等。', en: 'Invalid body or fields: invalid_parent, invalid_text, invalid_post, invalid_tags, invalid_refs, invalid_index, invalid_id, unknown_field, ref_cycle, invalid document, etc.' },
  { code: '401', zh: '未登录或会话失效：{ "error": "authentication required" }。', en: 'Missing or expired session: { "error": "authentication required" }.' },
  { code: '403', zh: '不是文档成员（no access to this document）、非所有者执行所有者操作（owner only）、试用沙盒受限（guest_restricted，如上传 / 邀请 / AI）。', en: 'Not a document member (no access to this document), non-owner on owner-only actions (owner only), or sandbox restriction (guest_restricted, e.g. upload / invite / AI).' },
  { code: '404', zh: 'document_not_found、node_not_found、parent_not_found、快照不存在。', en: 'document_not_found, node_not_found, parent_not_found, or snapshot not found.' },
  { code: '409', zh: 'duplicate_id、root_immovable、root_not_deletable、node_limit、doc_limit / guest_doc_limit、snapshot_limit，以及注册冲突等。', en: 'duplicate_id, root_immovable, root_not_deletable, node_limit, doc_limit / guest_doc_limit, snapshot_limit, and registration conflicts.' },
  { code: '413', zh: '文档 JSON 超过 8 MiB（document too large）。', en: 'Document JSON above 8 MiB (document too large).' },
  { code: '429', zh: '触发限流，响应带 Retry-After 头（秒），正文为 { "error": "too many requests, please retry later" }。', en: 'Rate limited; the response carries a Retry-After header in seconds and { "error": "too many requests, please retry later" }.' }
];

const LIMITS = [
  { zh: '单文档节点数', en: 'Nodes per document', v: '10,000' },
  { zh: '单文档 JSON 大小', en: 'Document JSON size', v: '8 MiB' },
  { zh: '每账号文档数', en: 'Documents per account', v: '200（试用沙盒 3） · 200 (sandbox 3)' },
  { zh: '每文档快照数', en: 'Snapshots per document', v: '500' },
  { zh: '单张上传图片', en: 'Image upload size', v: '10 MB' },
  { zh: 'AI 调用', en: 'AI calls', v: '30 次 / 5 分钟 / 账号 · 30 / 5 min / account' },
  { zh: '登录限流', en: 'Login rate limit', v: '10 / 5 min / 账号 + 60 / 5 min / IP' },
  { zh: '注册限流', en: 'Registration rate limit', v: '20 / 小时 / IP · 20 / hour / IP' }
];

function codeBlock(text) {
  return '<pre class="dev-code"><code>' + esc(text) + '</code></pre>';
}

function methodBadge(method) {
  return '<span class="dev-method ' + esc(String(method).toLowerCase()) + '">' + esc(method) + '</span>';
}

function step(n, title, text, blocks) {
  return '<div class="dev-step"><h3><i>' + esc(n) + '</i>' + esc(title) + '</h3>'
    + '<p>' + esc(text) + '</p>' + blocks + '</div>';
}

function renderDeveloperPage(lang, base) {
  const code = lang === 'zh' ? 'zh' : 'en';
  const ui = UI[code];
  const pathname = '/developer';
  const canonical = (base || '') + pathname;
  const url = canonical || pathname;

  const facts = '<div class="dev-facts">'
    + '<div class="dev-fact"><b>' + esc(ui.factsBase) + '</b><span>' + esc(ui.factsBaseVal) + '</span></div>'
    + '<div class="dev-fact"><b>' + esc(ui.factsFormat) + '</b><span>' + esc(ui.factsFormatVal) + '</span></div>'
    + '<div class="dev-fact"><b>' + esc(ui.factsAuth) + '</b><span>' + esc(ui.factsAuthVal) + '</span></div>'
    + '<div class="dev-fact"><b>' + esc(ui.factsAccess) + '</b><span>' + esc(ui.factsAccessVal) + '</span></div>'
    + '</div>';

  const hero = '<nav class="fp-crumb" aria-label="breadcrumb"><a href="/">' + esc(ui.crumbHome)
    + '</a><span>›</span><span>' + esc(ui.crumbDev) + '</span></nav>'
    + '<section class="fp-hero"><span class="fp-kicker">' + esc(ui.kicker) + '</span>'
    + '<h1>' + esc(ui.h1) + '</h1><p class="fp-lead">' + esc(ui.lead) + '</p>'
    + '<div class="fp-cta"><a class="fp-btn primary" href="/try">' + esc(ui.ctaTry) + '</a>'
    + '<a class="fp-btn" href="/features/api">' + esc(ui.ctaFeatures) + '</a>'
    + '<a class="fp-btn" href="/">' + esc(ui.ctaHome) + '</a></div></section>' + facts;

  const quick = '<section class="fp-sec dev-article"><h2>' + esc(ui.quickTitle) + '</h2>'
    + '<p>' + esc(ui.quickLead) + '</p>'
    + step('1', ui.step1Title, ui.step1Text, codeBlock(CODE.login) + '<p class="dev-sub">' + esc(ui.step1Res) + '</p>' + codeBlock(CODE.loginRes))
    + step('2', ui.step2Title, ui.step2Text, codeBlock(CODE.createDoc) + '<p class="dev-sub">' + esc(ui.step1Res) + '</p>' + codeBlock(CODE.createDocRes))
    + step('3', ui.step3Title, ui.step3Text, codeBlock(CODE.addNode) + '<p class="dev-sub">' + esc(ui.step1Res) + '</p>' + codeBlock(CODE.addNodeRes))
    + step('4', ui.step4Title, ui.step4Text, codeBlock(CODE.getContent) + '<p class="dev-sub">' + esc(ui.step4Res) + '</p>' + codeBlock(CODE.getContentRes))
    + '</section>';

  const modelFields = ui.modelFields.map((pair) =>
    '<li><code>' + esc(pair[0]) + '</code> — ' + esc(pair[1]) + '</li>').join('');
  const moreTitle = code === 'zh' ? '更多真实请求与响应' : 'More real requests and responses';
  const model = '<section class="fp-sec dev-article"><h2>' + esc(ui.modelTitle) + '</h2>'
    + '<p>' + esc(ui.modelLead) + '</p>' + codeBlock(CODE.model)
    + '<ul>' + modelFields + '</ul>'
    + '<h3>' + esc(moreTitle) + '</h3>'
    + '<div class="dev-step"><h3><i>P</i>PATCH /api/documents/:docId/nodes/n1</h3>' + codeBlock(CODE.patchNode) + codeBlock(CODE.patchNodeRes) + '</div>'
    + '<div class="dev-step"><h3><i>D</i>DELETE / PUT /content / Snapshot</h3>' + codeBlock(CODE.deleteNodeRes + '\n' + CODE.putContentRes + '\n' + CODE.snapshotRes) + '</div>'
    + '</section>';

  const endpointHtml = ENDPOINTS.map((group) => {
    const rows = group.rows.map((r) => '<tr><td>' + methodBadge(r.m) + '</td><td class="path">'
      + esc(r.p) + '</td><td>' + esc(r[code]) + '</td></tr>').join('');
    return '<h3>' + esc(group.title[code]) + '</h3><div class="dev-tablewrap"><table class="dev-table"><thead><tr>'
      + '<th>' + esc(ui.tableMethod) + '</th><th>' + esc(ui.tablePath) + '</th><th>' + esc(ui.tableDesc) + '</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }).join('');
  const endpoints = '<section class="fp-sec dev-article"><h2>' + esc(ui.endpointsTitle) + '</h2>'
    + '<p>' + esc(ui.endpointsLead) + '</p>' + endpointHtml + '</section>';

  const statusRows = STATUS_ROWS.map((r) => '<tr><td><span class="dev-method ' + (r.code[0] === '4' ? 'delete' : 'get') + '">'
    + esc(r.code) + '</span></td><td>' + esc(r[code]) + '</td></tr>').join('');
  const errors = '<section class="fp-sec dev-article"><h2>' + esc(ui.errorsTitle) + '</h2>'
    + '<p>' + esc(ui.errorsLead) + '</p>'
    + '<p class="dev-sub">' + esc(ui.errorSampleTitle) + '</p>' + codeBlock(CODE.errors)
    + '<h3>' + esc(ui.statusTitle) + '</h3><div class="dev-tablewrap"><table class="dev-table">'
    + '<thead><tr><th>HTTP</th><th>' + esc(ui.tableDesc) + '</th></tr></thead><tbody>' + statusRows + '</tbody></table></div>'
    + '</section>';

  const limitRows = LIMITS.map((l) => '<tr><td>' + esc(l[code]) + '</td><td><code>' + esc(l.v) + '</code></td></tr>').join('');
  const limitHead = code === 'zh' ? '限制' : 'Limit';
  const limits = '<section class="fp-sec dev-article"><h2>' + esc(ui.limitsTitle) + '</h2>'
    + '<p>' + esc(ui.limitsLead) + '</p><div class="dev-tablewrap"><table class="dev-table" style="min-width:420px">'
    + '<thead><tr><th>' + esc(ui.tableDesc) + '</th><th>' + limitHead + '</th></tr></thead>'
    + '<tbody>' + limitRows + '</tbody></table></div>'
    + '<h3>' + esc(ui.concurrencyTitle) + '</h3><p>' + esc(ui.concurrencyP) + '</p>'
    + '<ul>' + ui.concurrencyList.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'
    + '</section>';

  const related = '<section class="fp-sec dev-article"><h2>' + esc(ui.relatedTitle) + '</h2>'
    + '<div class="fp-others"><a href="/features/api">' + esc(ui.relatedApi) + '</a>'
    + '<a href="/features/references">' + esc(ui.relatedRefs) + '</a>'
    + '<a href="/features">' + esc(ui.relatedFeatures) + '</a></div></section>';

  const body = hero + quick + model + endpoints + errors + limits + related;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'TechArticle',
        headline: ui.title,
        description: ui.description,
        inLanguage: ui.htmlLang,
        url,
        about: 'Nous Canvas HTTP API'
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: ui.crumbHome, item: (base || '') + '/' },
          { '@type': 'ListItem', position: 2, name: ui.crumbDev, item: url }
        ]
      }
    ]
  };
  return renderPublicShell({ lang: code, title: ui.title, description: ui.description, canonical, pathname, jsonLd, body });
}

export { renderDeveloperPage };
