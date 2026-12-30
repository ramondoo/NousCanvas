/*
 * Nous Canvas UI i18n (classic script -> window.T / window.MMI18N).
 *
 * The UI is written in Chinese; `T('source string', vars)` returns the source
 * string for the Chinese UI and the English translation when the browser (or
 * the saved preference) asks for English. Unknown strings fall back to the
 * source text, so a missing translation can never blank out the interface.
 *
 * Language resolution order:
 *   1. the nouscanvas_lang cookie (written when the visitor picks a language,
 *      so the choice stays fixed across pages and visits)
 *   2. legacy localStorage 'nouscanvas.lang' (mirrored into the cookie)
 *   3. navigator.languages / navigator.language: any zh-* -> Chinese,
 *      any en-* -> English
 *   4. anything else / no usable signal -> English
 *
 * Static markup is translated through data attributes:
 *   data-i18n="..."             -> textContent
 *   data-i18n-title="..."       -> title
 *   data-i18n-placeholder="..." -> placeholder
 *   data-i18n-aria="..."        -> aria-label
 *   data-i18n-content="..."     -> content attribute (meta tags)
 */
(function () {
  'use strict';

  var EN = {};
  Object.assign(EN, {
    /* ---------------- top bar / chrome ---------------- */
    'Nous Canvas — 在线协作思维导图': 'Nous Canvas — Collaborative Mind Maps',
    'Nous Canvas 是一款以思维导图为核心的在线协作知识工作台：无限画布、实时协作、AI 辅助整理、快照历史与文档分享。先试用，再注册。':
      'Nous Canvas is a collaborative knowledge workspace built around mind maps: infinite canvas, real-time collaboration, AI-assisted organizing, snapshot history and document sharing. Try it first, then sign up.',
    '切换为英文': 'Switch to English',
    '切换为中文': 'Switch to Chinese',
    '文件': 'File',
    '文件：新建、我的文档、分享当前文档': 'File: new document, my documents, share current document',
    '文件 · {title}': 'File · {title}',
    '编辑': 'Edit',
    '编辑菜单：⌘F 搜索 / Tab 新增子节点 / Shift+Tab 新增引用子节点 / Enter 新增同级节点 / F2 重命名 / Delete 删除':
      'Edit menu: ⌘F search / Tab add child / Shift+Tab add reference child / Enter add sibling / F2 rename / Delete delete',
    'AI：生成报告 / 修改当前文档': 'AI: generate a report / edit the current document',
    '历史': 'History',
    '历史：保存快照 / 恢复快照 / 查看快照列表': 'History: save, restore or view snapshots',
    '显示': 'Display',
    '显示：布局、层级、适配视图': 'Display: layout, depth, fit to view',
    '帮助': 'Help',
    '帮助：演示 / 样例、反馈问题': 'Help: demo / samples, send feedback',
    '退出': 'Sign out',
    '退出登录': 'Sign out',
    '系统状态（调试信息）': 'System status (debug info)',
    '准备中…': 'Preparing…',

    /* ---------------- guest sandbox (/try) ---------------- */
    '试用模式': 'Trial mode',
    '注册保存': 'Save to account',
    '注册账号以长期保存，当前试用内容会一并保留': 'Create an account to keep this work; everything you made so far comes with it',
    '试用模式 · 约 {h} 小时后自动清理': 'Trial mode · cleaned up in about {h}h',
    '试用模式 · 数据会自动清理': 'Trial mode · this workspace is temporary',
    '先试用，无需注册': 'Try',
    '注册后即可云端保存、邀请成员并使用 AI；当前试用内容会一并保留。':
      'Sign up to save to the cloud, invite members and use AI. Your trial content is kept.',
    '你正在试用模式；完成注册后当前内容会一并保留。':
      'You are in trial mode; create an account to keep your current work.',
    '确认邮件已发送，点击链接后试用内容会保留。':
      'Confirmation email sent; click the link to keep your trial content.',
    '注册后即可邀请成员协作；当前试用内容会一并保留。':
      'Sign up to invite members. Your trial content is kept.',
    '注册后即可使用 AI 整理文档；当前试用内容会一并保留。':
      'Sign up to use AI on this document. Your trial content is kept.',
    '试用模式不支持上传图片，注册后可用': 'Image upload is not available in trial mode; sign up to use it',
    '试用沙盒最多 {n} 个文档，注册后即可创建更多。':
      'The trial workspace holds up to {n} documents. Sign up to create more.',
    '试用名额暂时用完，请稍后再试，或直接注册账号。':
      'No trial slots left right now. Try again later, or create an account.',
    '试用模式已关闭，请注册或登录后使用。': 'Trial mode is turned off. Please sign up or sign in.',
    '试用会话创建失败，请注册或登录后使用。': 'Could not start a trial session. Please sign up or sign in.',
    '该邮箱或用户名已被占用，请换一个再试（试用内容仍在本浏览器里）。':
      'That email or username is taken. Try another one (your trial content stays in this browser).',
    '试用模式 · 剩余 {t}': 'Trial mode · {t} left',
    '剩余 {t}': '{t} left',
    '{d}天{h}时': '{d}d {h}h',
    '{h}时{m}分': '{h}h {m}m',
    '{m}分{s}秒': '{m}m {s}s',
    '未验证': 'Unverified',
    '未验证 · 剩余 {t}': 'Unverified · {t} left',
    '已到期': 'expired',
    '{d} 天 {h} 小时': '{d}d {h}h',
    '{h} 小时 {m} 分': '{h}h {m}m',
    '{m} 分 {s} 秒': '{m}m {s}s',
    '邮箱尚未验证，点击查看验证方式': 'Email not verified; click for ways to verify',
    '或用第三方账号完成验证：': 'Or verify with a third-party account:',
    '完成邮箱验证后，账号和文档才会长期保存；未验证账号到期后会连同文档一起删除。':
      'Verify your email to keep this account and its documents. Unverified accounts and their documents are deleted when the countdown ends.',
    '使用 {provider} 登录': 'Sign in with {provider}',
    '使用 {provider} 登录验证': 'Sign in with {provider} to verify',
    '使用第三方账号登录或注册': 'Sign in or sign up with a third-party account',
    '或使用邮箱': 'or use email',
    '该邮箱使用第三方账号注册，请使用 {providers} 登录。':
      'This email was registered with a third-party account. Sign in with {providers}.',
    '该邮箱使用第三方账号注册，请使用上方按钮登录。':
      'This email was registered with a third-party account. Use the buttons above to sign in.',
    '该邮箱已注册，请直接登录。登录后，试用期间编辑的内容会自动保存到你的账号。':
      'This email already has an account. Sign in instead; your trial edits will be saved to that account automatically.',
    '新的确认邮件已发送，请查收。': 'A new confirmation email was sent; please check your inbox.',
    '正在发送…': 'Sending…',
    '已取消第三方登录。': 'Third-party sign-in was cancelled.',
    '第三方登录已过期，请重新点击登录按钮。': 'The third-party sign-in expired; click the button again.',
    '第三方登录失败，请稍后重试或使用邮箱登录。': 'Third-party sign-in failed. Try again later or use email.',
    '无法为这个第三方账号创建登录，请换一种方式。': 'Could not create a login for that third-party account. Try another way.',
    '服务器未正确配置第三方登录。': 'The server is missing its third-party sign-in configuration.',
    '第三方登录失败，请重试。': 'Third-party sign-in failed; please retry.',

    /* ---------------- landing page ---------------- */
    '首页': 'Home',
    '功能': 'Features',
    '订阅': 'Pricing',
    '试用': 'Trial',
    '登录': 'Sign in',
    '无需安装 · 浏览器打开即用': 'No install · works in the browser',
    '在线编辑 · 无需安装 · 免费使用': 'Edit online · no install · free to use',
    '在线编辑，无需安装': 'Edit online, no install',
    '免费使用': 'Free to use',
    '在线编辑：无需安装任何软件，浏览器打开即用；免费注册即可长期保存':
      'Edit online with no install — just open it in the browser; a free account keeps your work saved',
    '在线及跨设备（手机、桌面）': 'Online and cross-device (phone, desktop)',
    '浏览器打开即可在线编辑，无需安装；手机上随手记的想法，在桌面电脑上立刻就能接着改，改动实时同步。':
      'Edit online in your browser with nothing to install; a thought captured on your phone is ready to continue on your desktop, syncing live.',
    '把脑子里的一团乱麻，写成一张能一起改的图。':
      'Turn a tangle of thoughts into a map you can edit together.',
    'Nous Canvas 是围绕思维导图的协作知识工作台：无限画布、实时同步、每个节点都能展开成长篇笔记，历史随时回看，AI 帮你整理成摘要或新图。':
      'Nous Canvas is a collaborative knowledge workspace built around mind maps: an infinite canvas, real-time sync, long-form notes on every node, snapshot history, and AI that turns it into summaries or a new map.',
    '先试用 2 小时，无需注册': 'Try it for 2 hours, no sign-up',
    '登录 / 注册': 'Sign in / Sign up',
    '实时协作：同一张图多人同时编辑，改动立即合并':
      'Real-time collaboration: edit the same map together, changes merge instantly',
    '节点即笔记：每个节点都能写成一整篇可排版的详细内容':
      'Nodes are notes: every node can hold a full formatted document',
    'AI 帮你整理：总结、报告、文字生成导图，一句话就能改图':
      'AI organisation: summaries, reports, text-to-map, and one-sentence edits',
    '一个账号可以拥有多个思维导图，也可以邀请同事一起写。':
      'One account can hold many maps, and you can invite teammates to write together.',
    '我们会妥善保护你的账号；使用同一邮箱登录不会产生重复账号。':
      'We keep your account safe. Signing in with the same email never creates a duplicate account.',
    '为「想清楚」而做的画布': 'A canvas built for thinking things through',
    '从随手记下第一个想法，到整理成完整方案，都在同一张图里完成。':
      'From jotting down the first idea to a complete plan, it all happens on one map.',
    '键盘就能画完一张图': 'Draw a whole map from the keyboard',
    'Tab 加子节点、Enter 加同级，选中即改名；拖动、框选、复制整棵子树。':
      'Tab adds a child, Enter adds a sibling, selection renames; drag, box-select and copy whole subtrees.',
    '实时协作，不互相覆盖': 'Real-time collaboration, no overwriting',
    '实时同步，不互相覆盖：多人同时编辑，断线重连后自动合并，还能看到谁在看哪个节点。':
      'Real-time sync that never overwrites: edit together, merge automatically after a reconnect, and see who is looking at which node.',
    '手机、平板、桌面，打开就能用': 'Phone, tablet or desktop — just open it',
    '同一个网址自动适配不同设备：桌面用键盘与功能区，手机和平板用触控菜单、快捷条与手势，改动实时同步。':
      'One URL adapts to every device: keyboard and ribbon on desktop, touch menus, quick bar and gestures on phone and tablet, syncing live.',
    'API 方便与其他系统对接': 'API for easy system integration',
    '提供 JSON HTTP API：整篇读写或按节点增删改，支持标签、引用与帖子；写入与编辑器走同一通道，改动实时可见。':
      'A JSON HTTP API: read or replace a document, or edit nodes with tags, references and notes; writes use the editor’s path and appear live.',
    '每个节点都是一篇笔记': 'Every node is a note',
    '节点标题只是提纲，右键「编辑帖子」可写排版、表格、代码、图片与公式。':
      'A node title is just the outline; right-click "Edit post" to write formatted text, tables, code, images and maths.',
    '引用节点：一处修改，处处同步': 'Reference nodes: change once, update everywhere',
    '同一个节点可被多处引用为虚线实例；改原节点，所有引用处同步更新，适合复用公共结论、术语和子方案。':
      'Reuse one node in several places as a dashed reference; edit the original and every reference updates — great for shared conclusions, glossary terms and sub-plans.',
    '了解详情 →': 'Learn more →',
    '查看全部功能详情 →': 'Explore all features →',
    '开发者': 'Developers',
    '历史随时回看': 'Look back at any snapshot',
    '给图留快照，翻看任意快照，对比结构增删与帖子行级差异。':
      'Snapshot the map, browse any snapshot and compare structural changes and line-level post diffs.',
    'AI 帮你整理': 'Let AI organise it',
    '一键总结、生成报告、把一段文字变成导图，或用一句话让它直接改这张图。':
      'Summarise, generate a report, turn text into a map, or edit the map with one sentence.',
    'AI 能力持续进化': 'AI that keeps improving',
    '总结、报告、文字生成导图、一句话改图都已支持；我们会持续投入模型与提示词，让结果更准确、更贴近你的表达。':
      'Summaries, reports, text-to-map and one-sentence edits are supported today. We keep investing in models and prompts so results become more accurate and closer to what you mean.',
    '订阅计划': 'Subscription plans',
    '免费注册即可长期保存；Professional 与 Team 计划还在准备中，上线后会在这里公布。':
      'Free accounts keep your data long-term. Professional and Team plans are being prepared and will be announced here.',
    '无需信用卡': 'No credit card needed',
    '免登录试用，2 小时有效期': 'Trial without an account, valid for 2 hours',
    '可原地升级为正式账号': 'Upgrade in place to a full account',
    '邀请、附件与 AI 需注册后使用': 'Invites, attachments and AI need an account',
    '立即试用': 'Start the trial',
    '免费': 'Free',
    '注册即用': 'Sign up and use',
    '完成注册即可使用': 'Just create an account',
    '数据长期保存': 'Your data stays saved',
    'AI 整理与生成基础额度': 'Basic AI organising and generation quota',
    '免费注册': 'Create a free account',
    '专业版': 'Professional',
    '即将推出': 'Coming soon',
    '更大的 AI 整理与生成额度': 'A larger AI organising and generation quota',
    '更多文档与历史快照': 'More documents and snapshot history',
    '模板与高级导出（规划中）': 'Templates and advanced export (planned)',
    '优先体验新功能': 'Early access to new features',
    '敬请期待': 'Stay tuned',
    '团队': 'Team',
    '团队成员与权限管理': 'Team members and roles',
    '团队共享空间': 'Shared team space',
    '审计与备份策略': 'Audit and backup policies',
    '团队 AI 额度': 'Team AI quota',
    '先试用，再决定。让 AI 帮你把想法整理成方案。':
      'Try first, decide later. Let AI turn your ideas into a plan.',
    '请输入有效的邮箱地址': 'Please enter a valid email address',
    '正在进入…': 'Entering…',
    '该邮箱或用户名已被占用，请换一个再试。': 'That email or username is taken. Try another one.',



    /* ---------------- canvas / hud ---------------- */
    '中心主题': 'Central topic',
    '{mode} · 可见实例 {vis}/{inst} · 节点 {nodes} · 引用 {refs} · 选中 {sel} · 在线 {online} · 布局 {ms}ms · {fps} fps · v{version}':
      '{mode} · visible {vis}/{inst} · nodes {nodes} · refs {refs} · selected {sel} · online {online} · layout {ms}ms · {fps} fps · v{version}',
    ' · 只读预览': ' · read-only preview',
    ' · 标签过滤 {n}': ' · tag filter {n}',
    '未保存': 'Unsaved',
    '保存中…': 'Saving…',
    '已保存': 'Saved',
    '保存失败': 'Save failed',
    '离线': 'Offline',
    '画布': 'Canvas',
    '适配视图': 'Fit to view',
    '新节点': 'New node',
    '未命名': 'Untitled',
    '节点': 'Node',
    '帖子': 'Post',

    /* ---------------- node context menu ---------------- */
    '只看这个分支': 'Focus this branch',
    '打开原始节点': 'Open original node',
    '查看帖子…': 'View post…',
    '等 {n} 个': 'and {n} more',
    '标签：{tags}': 'Tags: {tags}',
    '标签：无': 'Tags: none',
    '复制节点文本': 'Copy node text',
    '返回全部': 'Back to all',
    '返回当前文档': 'Back to current document',
    '新增子节点 (Tab)': 'Add child (Tab)',
    '新增引用子节点 (Shift+Tab)': 'Add reference child (Shift+Tab)',
    '新增同级节点 (Enter)': 'Add sibling (Enter)',
    '删除节点 (Delete)': 'Delete node (Delete)',
    '重命名 (F2)': 'Rename (F2)',
    '编辑详情…': 'Edit details…',
    '标签…': 'Tags…',
    '复制子树 (⌘C)': 'Copy subtree (⌘C)',
    '粘贴为子节点 (⌘V)': 'Paste as child (⌘V)',
    '剪切子树 (⌘X)': 'Cut subtree (⌘X)',
    '展开子树': 'Expand subtree',
    '折叠子树': 'Collapse subtree',
    '将删除 {n} 个节点，且不可恢复。建议先保存一个快照。继续？':
      'This deletes {n} nodes and cannot be undone. Save a snapshot first? Continue?',
    '生成样例会覆盖当前文档，且不可恢复。建议先保存一个快照。继续？':
      'Generating the sample overwrites the current document and cannot be undone. Save a snapshot first? Continue?'
  });
  Object.assign(EN, {
    /* ---------------- reference / search ---------------- */
    '添加引用节点': 'Add reference node',
    '添加引用节点 · 挂到「{parent}」': 'Add reference node · under “{parent}”',
    '输入关键词搜索节点…': 'Type keywords to search nodes…',
    '没有匹配的节点': 'No matching nodes',
    '不可引用': 'cannot reference',
    '根': 'Root',
    '取消': 'Cancel',
    '确认加为引用': 'Add as reference',
    '搜索定位': 'Search & locate',
    '名称': 'Name',
    '标签': 'Tags',
    '输入节点名称关键词，可空格分隔多个': 'Node name keywords; separate several with spaces',
    '输入文字筛选已有标签…': 'Type to filter existing tags…',
    '名称与标签可同时使用；多个「包含」标签需同时满足，「不包含」标签不能出现。':
      'Name and tags combine; every “include” tag must match and “exclude” tags must not appear.',
    '清空筛选': 'Clear filters',
    '关闭': 'Close',
    '完成': 'Done',
    '包含': 'Include',
    '不包含': 'Exclude',
    '包含：{name}': 'Include: {name}',
    '不包含：{name}': 'Exclude: {name}',
    '包含标签 {name}': 'Include tag {name}',
    '不包含标签 {name}': 'Exclude tag {name}',
    '删除筛选条件': 'Remove filter',
    '删除筛选条件 {name}': 'Remove filter {name}',
    '已有 {n} 个节点': ['{n} nodes', '{n} node'],
    '“{kw}”': '"{kw}"',

    /* ---------------- tag modal ---------------- */
    '标签 · {name}': 'Tags · {name}',
    '已添加标签': 'Applied tags',
    '添加标签': 'Add tag',
    '搜索已有标签，或输入新标签名称': 'Search existing tags or type a new tag name',
    '只读预览，只能查看标签。': 'Read-only preview: tags can only be viewed.',
    '从下方结果点「使用」把标签应用到当前节点；输入新名称可「添加标签并使用」。搜索时可用 #标签 包含、No 标签 排除。':
      'Pick “Use” below to apply a tag to this node; a new name becomes “Add tag and use”. Searching supports #tag to include and No tag to exclude.',
    '暂无标签': 'No tags',
    '还没有标签，可从下方选择或添加': 'No tags yet; pick one below or add a new one',
    '删除标签「{tag}」': 'Remove tag “{tag}”',
    '删除标签 {tag}': 'Remove tag {tag}',
    '只读预览，只能查看已添加的标签': 'Read-only preview: only applied tags can be viewed',
    '「{kw}」已添加': '“{kw}” is already applied',
    '没有匹配的标签': 'No matching tags',
    '暂无其他标签，输入名称后可直接添加': 'No other tags; type a name to add one',
    '新标签': 'New tag',
    '添加标签并使用': 'Add tag and use',
    '使用': 'Use',

    /* ---------------- canvas tag filter ---------------- */
    '标签过滤': 'Tag filter',
    '按标签过滤画布': 'Filter canvas by tag',
    '包含的标签需同时满足；不包含的标签不能出现。被过滤掉的节点及其整棵子树会从画布隐藏。':
      'Included tags must all match and excluded tags must not appear. Filtered-out nodes and their whole subtree are hidden from the canvas.',
    '清除过滤': 'Clear filter',
    '清除标签过滤': 'Clear tag filter',
    '按标签过滤…': 'Filter by tag…',
    '按标签过滤…（已启用）': 'Filter by tag… (active)',

    /* ---------------- visit / presence ---------------- */
    '访问历史': 'Visit history',
    '访问历史：点条目快速回退': 'Visit history: click an entry to jump back',
    '返回上一个访问的节点': 'Back to the previously visited node',
    '清空': 'Clear',
    '清空访问历史': 'Clear visit history',
    '暂无访问记录': 'No visits yet',
    '在线': 'Online',
    '暂无其他在线': 'No one else online',
    '正在连接…': 'Connecting…',
    '正在重连…': 'Reconnecting…',
    '未连接': 'Not connected',
    '（我）': ' (me)',
    '访客': 'Guest',
    '访客-{id}': 'Guest-{id}',
    '有他人更新了文档': 'Someone else updated this document',
    '刷新': 'Refresh',

    /* ---------------- post editor / snapshots ---------------- */
    '用 Markdown 写点什么…': 'Write something in Markdown…',
    '正在加载编辑器…': 'Loading editor…',
    '只读预览': 'Read-only preview',
    '自动保存中…': 'Auto-saving…',
    '已自动保存': 'Auto-saved',
    '快照历史': 'Snapshot history',
    '这次改了什么？': 'What changed?',
    '保存快照': 'Save snapshot',
    '可恢复历史 · 不支持导出': 'Restorable history · export not supported',
    '还没有快照。保存一个当前状态作为起点。': 'No snapshots yet. Save the current state as a starting point.',
    '基线 · 节点 {nodes} · 帖子 {posts}': 'Baseline · {nodes} nodes · {posts} posts',
    '节点 {nodes} · {parts}': ['{nodes} nodes · {parts}', '{nodes} node · {parts}'],
    '无结构变化': 'no structural change',
    '预览': 'Preview',
    '对比': 'Diff',
    '只读预览此快照': 'Read-only preview of this snapshot',
    '与当前工作区或另一个快照对比': 'Diff against the working copy or another snapshot',
    '正在保存快照…': 'Saving snapshot…',
    '已保存 s{seq} · 可恢复历史': 'Saved s{seq} · history can be restored',
    '恢复': 'Restore',
    '恢复此快照': 'Restore this snapshot',
    '用此快照覆盖当前工作区（会同步给所有协作者）': 'Overwrite the working copy with this snapshot (synced to all collaborators)',
    '恢复 s{seq} 会覆盖当前工作区（未保存的改动将丢失），并同步给所有协作者。建议先保存当前快照。继续？':
      'Restore s{seq}? This overwrites the working copy (unsaved changes are lost) and syncs to all collaborators. Save the current snapshot first if needed. Continue?',
    '正在恢复…': 'Restoring…',
    '已恢复到 s{seq}': 'Restored to s{seq}',
    '恢复失败：{msg}': 'Restore failed: {msg}',
    '保存失败：{msg}': 'Save failed: {msg}',
    '预览失败：{msg}': 'Preview failed: {msg}',
    '快照无效': 'Invalid snapshot',
    '只读预览 s{seq} · {msg}': 'Read-only preview s{seq} · {msg}',
    ' · 工作区已更新': ' · working copy updated',
    '返回当前': 'Back to current',
    '未知错误': 'Unknown error'
  });
  Object.assign(EN, {
    /* ---------------- snapshot diff ---------------- */
    '快照对比': 'Snapshot diff',
    '基准': 'Base',
    '目标': 'Target',
    '当前工作区': 'Working copy',
    '加载中…': 'Loading…',
    '对比失败：{msg}': 'Diff failed: {msg}',
    '当前文档无效': 'Invalid current document',
    '两个快照没有结构 / 文本差异': 'The two snapshots have no structural or text differences',
    '共 {n} 个节点有变化': ['{n} nodes changed', '{n} node changed'],
    '+{n} 新增': '+{n} added',
    '-{n} 删除': '-{n} removed',
    '~{n} 文本': '~{n} text',
    '▤{n} 帖子': '▤{n} posts',
    '↕{n} 移动': '↕{n} moved',
    '↔{n} 排序': '↔{n} reordered',
    '↗{n} 引用': '↗{n} refs',
    '#{n} 标签': '#{n} tags',
    '+ 新增': '+ added',
    '- 删除': '- removed',
    '~ 文本': '~ text',
    '▤ 帖子': '▤ post',
    '排序': 'Reordered',
    '↕ 移动': '↕ moved',
    '↔ 排序': '↔ reordered',
    '↗ 引用': '↗ refs',
    '# 标签': '# tags',
    '没有变更': 'No changes',
    '（空节点）': '(empty node)',
    '（根）': '(root)',
    '（空帖子）': '(empty post)',
    '定位到画布': 'Locate on canvas',
    '定位到基准快照的该节点': 'Locate this node in the base snapshot',
    '定位到目标快照的该节点': 'Locate this node in the target snapshot',
    '选择左侧变更查看详情；帖子变更会显示行级 diff。': 'Pick a change on the left for details; post changes show a line-level diff.',
    '文本变化（旧 → 新）': 'Text change (old → new)',
    '新增节点文本': 'Added node text',
    '删除节点文本': 'Removed node text',
    '移动（父节点变化）': 'Moved (parent changed)',
    '旧：{path}': 'Old: {path}',
    '新：{path}': 'New: {path}',
    '同一父节点下的 children 顺序发生变化（已用 LCS 标出被移动的节点）。':
      'Child order under the same parent changed (moved nodes are marked via LCS).',
    '引用变化': 'Reference changes',
    '标签变化': 'Tag changes',
    '帖子 diff · +{added} / -{removed}': 'Post diff · +{added} / -{removed}',

    /* ---------------- menus ---------------- */
    '新建': 'New',
    '我的文档': 'My documents',
    '分享当前文档': 'Share current document',
    '搜索定位 (⌘F)': 'Search & locate (⌘F)',
    '撤销 (⌘Z)': 'Undo (⌘Z)',
    '重做 (⇧⌘Z)': 'Redo (⇧⌘Z)',
    '演示 / 样例': 'Demo / samples',
    '生成 300 节点样例': 'Generate 300-node sample',
    '生成 1000 节点样例': 'Generate 1000-node sample',
    '生成 2000 节点样例': 'Generate 2000-node sample',
    '反馈问题': 'Send feedback',
    'AI 总结当前文档': 'AI summary of this document',
    '文字生成思维图': 'Text to mind map',
    '布局': 'Layout',
    '逻辑图': 'Logic chart',
    '平衡图': 'Balanced',
    '层级': 'Depth',
    '全部': 'All',
    '{n} 层': ['{n} levels', '{n} level'],
    '主题': 'Topic',
    '新想法': 'New idea',
    '再一个': 'Another one',
    '灵感 A': 'Idea A',
    'Nous Canvas 思维导图 · 演示': 'Nous Canvas mind map · demo',
    '选中「中心主题」': 'Select “Central topic”',
    'Tab 添加子节点「新想法」': 'Tab adds child “New idea”',
    'Enter 添加同级「再一个」': 'Enter adds sibling “Another one”',
    'F2 重命名 → 灵感 A': 'F2 rename → Idea A',
    '切换「平衡图」布局': 'Switch to “Balanced” layout',
    '加入引用节点（虚线 ↗）': 'Add a reference node (dashed ↗)',
    '双击节点：只看该分支': 'Double-click a node: focus that branch',
    '退出分支聚焦，返回完整视图': 'Leave branch focus, back to the full view'
  });
  Object.assign(EN, {
    /* ---------------- auth ---------------- */
    '用邮箱创建账号，一个账号可以拥有多个思维导图。': 'Create an account with your email; one account can hold several mind maps.',
    '登录或注册': 'Sign in or sign up',
    '以思维导图为核心的协作式知识工作台。': 'A collaborative knowledge workspace built around mind maps.',
    '无限画布思维导图：展开、引用与聚焦节点，快速梳理复杂信息。': 'Infinite-canvas mind maps: expand, reference and focus nodes to make sense of complex information.',
    '实时协作编辑：多人在同一张图上同时修改，改动即时合并，支持成员邀请与权限。': 'Real-time collaboration: edit the same map together with instant merging, member invites and permissions.',
    'AI 辅助整理：用自然语言指令生成报告或改写当前导图，修改可随时撤销。': 'AI-assisted organization: use natural-language prompts to generate a report or rewrite the current map, always undoable.',
    '快照历史与分享：手动保存快照，可恢复到任意已保存快照，并安全地分享文档。': 'Snapshot history & sharing: manual snapshots, restore any saved snapshot, and share documents safely.',
    '浏览器打开即用：界面随浏览器语言自动切换中文或英文。': 'Runs in the browser, with the interface switching between Chinese and English based on your browser language.',
    'Nous Canvas 是一款面向个人与团队的在线思维导图与知识管理应用。借助无限画布、实时协作、AI 辅助和快照历史，你可以更快地梳理思路、组织项目并沉淀知识。': 'Nous Canvas is an online mind-mapping and knowledge-management app for individuals and teams. With an infinite canvas, real-time collaboration, AI assistance and snapshot history, you can outline ideas, organize projects and capture knowledge faster.',
    '登录': 'Sign in',
    '注册': 'Sign up',
    '邮箱': 'Email',
    '用户名': 'Username',
    '显示名称': 'Display name',
    '密码': 'Password',
    '至少 8 位': 'At least 8 characters',
    '确认密码': 'Confirm password',
    '再输入一次密码': 'Enter the password again',
    '打开确认链接': 'Open confirmation link',
    '邮箱已验证，请使用刚才的邮箱和密码登录。': 'Email verified. Sign in with that email and password.',
    '确认链接无效或已过期，请重新发送确认邮件。': 'The confirmation link is invalid or expired; resend the email.',
    '发送失败': 'Send failed',
    '发送失败：{msg}': 'Send failed: {msg}',
    '开发模式确认链接：': 'Dev-mode confirmation link:',
    '如果账号存在且未验证，新的确认邮件已发送。': 'If the account exists and is unverified, a new confirmation email was sent.',
    '两次输入的密码不一致': 'The two passwords do not match',
    '邮箱还未验证，请点击邮件中的确认链接。': 'Email not verified yet; click the confirmation link in the email.',
    '开发模式：点击打开确认链接。': 'Dev mode: click to open the confirmation link.',
    '确认邮件已发送，请点击邮件中的链接后再登录。': 'Confirmation email sent; click the link in it before signing in.',
    '注册成功，正在进入…': 'Signed up, entering…',
    '请求失败': 'Request failed',

    /* ---------------- documents / sharing ---------------- */
    '点击文档打开；新建文档请使用「文件 → 新建」。': 'Click a document to open it; create one with “File → New”.',
    '还没有文档，请使用「文件 → 新建」创建。': 'No documents yet; create one with “File → New”.',
    '新建文档': 'New document',
    '文档标题': 'Document title',
    '例如：产品规划': 'e.g. Product plan',
    '新文档': 'New document',
    '创建文档': 'Create document',
    '创建中…': 'Creating…',
    '创建失败': 'Create failed',
    '创建失败：{msg}': 'Create failed: {msg}',
    '删除失败': 'Delete failed',
    '删除失败：{msg}': 'Delete failed: {msg}',
    '确定删除「{name}」？此操作不可恢复，会同时删除快照、成员和附件。':
      'Delete “{name}”? This cannot be undone and also removes snapshots, members and attachments.',
    '删除': 'Delete',
    '重命名': 'Rename',
    '子节点': 'Child',
    '同级': 'Sibling',
    '更多…': 'More…',
    '分享': 'Share',
    '撤销': 'Undo',
    '重做': 'Redo',
    '搜索': 'Find',
    '引用': 'Ref',
    '快照': 'Snapshot',
    '适配': 'Fit',
    '助手': 'AI',
    '导图': 'Map',
    '示例': 'Sample',
    '反馈': 'Feedback',
    '语言': 'Lang',
    '菜单': 'Menu',
    '当前用户': 'Current user',
    '返回上一层': 'Up one level',
    '保存快照…': 'Save snapshot…',
    '快照列表': 'Snapshots',
    '布局：逻辑图': 'Layout: Logic',
    '布局：平衡图': 'Layout: Balanced',
    '布局：逻辑图 / 平衡图': 'Layout: logic / balanced',
    '显示到第几层': 'Visible depth',
    '层级…': 'Depth…',
    '层级：全部': 'Depth: All',
    '层级：{n} 层': ['Depth: {n} levels', 'Depth: 1 level'],
    '返回': 'Back',
    '保存': 'Save',
    '已保存快照 s{seq}': 'Saved snapshot s{seq}',
    '快照可随时恢复为当前工作区。': 'Snapshots can be restored to the working copy at any time.',
    '标签过滤…': 'Tag filter…',
    '删除文档': 'Delete document',
    '拥有者': 'Owner',
    '成员': 'Member',
    '可编辑': 'Can edit',
    '待注册/登录后加入': 'Joins after signing up/in',
    '暂无成员信息': 'No members yet',
    '当前文档：': 'Current document:',
    '邀请成员的邮箱': 'Email of the member to invite',
    '邀请': 'Invite',
    '邀请中…': 'Inviting…',
    '邀请失败': 'Invite failed',
    '邀请失败：{msg}': 'Invite failed: {msg}',
    '已加入文档': 'Added to the document',
    '已记录邀请，对方注册/登录后自动加入': 'Invite recorded; they join after signing up/in',
    '邀请需对方先注册或登录后自动加入。': 'Invitees join automatically after they sign up or sign in.',
    '邀请后对方会收到邮件；也可复制邀请链接通过 IM 发送。': 'They will receive an email; you can also copy the invite link and send it in a chat.',
    '复制邀请链接': 'Copy invite link',
    '已复制': 'Copied',
    '邀请链接已复制：{url}': 'Invite link copied: {url}',
    '复制失败，请手动复制：{url}': 'Copy failed; please copy manually: {url}',
    '邀请邮件已发送，也可复制链接通过 IM 发送。': 'Invitation email sent; you can also copy the link and send it in a chat.',
    '已记录邀请；对方未注册，可复制邀请链接发给对方。': 'Invite saved. Copy the link and send it to them.',
    '邀请链接无效或已被使用。': 'This invite link is invalid or has already been used.',
    '{inviter} 邀请你协作编辑「{doc}」，请使用 {email} 登录或注册。': '{inviter} invited you to edit "{doc}". Continue with {email} by signing in or up.',
    '有人': 'Someone',
    '共享文档': 'a shared document',
    '只有文档拥有者可以邀请成员。': 'Only the document owner can invite members.',
    '正在加载成员…': 'Loading members…',

    /* ---------------- feedback ---------------- */
    '描述遇到的问题或建议；提交时会附带当前账号和正在查看的文档信息。':
      'Describe the problem or suggestion; your account and current document are attached automatically.',
    '例如：点击某个节点后出现异常…': 'e.g. clicking a node throws an error…',
    '提交反馈': 'Submit feedback',
    '请先描述遇到的问题': 'Please describe the problem first',
    '提交中…': 'Submitting…',
    '提交失败': 'Submit failed',
    '提交失败：{msg}': 'Submit failed: {msg}',
    '反馈已提交，谢谢！': 'Feedback submitted, thanks!',
    '已提交': 'Submitted',
    '快捷键：⌘Enter 提交': 'Shortcut: ⌘Enter to submit',

    /* ---------------- AI ---------------- */
    'AI 助手': 'AI assistant',
    '输入总结重点或修改要求。报告会完整提取节点、帖子、引用、标签等图中信息；生成报告不会改动文档，修改会直接应用到当前思维图，可用撤销恢复。':
      'Say what to summarize or change. Reports extract nodes, posts, references and tags; generating a report never edits the document, while edits apply to the current map and can be undone.',
    '例如：总结当前文档并生成报告；或把功能节点整理成三组并补充帖子…':
      'e.g. summarize this document into a report; or group the feature nodes into three groups and add posts…',
    '生成报告': 'Generate report',
    '修改当前文档': 'Edit current document',
    '快捷键：⌘Enter 修改当前文档': 'Shortcut: ⌘Enter to edit the current document',
    '复制': 'Copy',
    '生成的 Markdown 报告会显示在这里。': 'The generated Markdown report appears here.',
    '正在生成 Markdown 报告…': 'Generating the Markdown report…',
    'AI 正在整理报告…': 'AI is preparing the report…',
    '生成报告失败': 'Report generation failed',
    '生成报告失败：{msg}': 'Report generation failed: {msg}',
    '报告为空': 'The report is empty',
    'AI 已生成 Markdown 报告': 'AI generated the Markdown report',
    '已生成本地 Markdown 报告': 'Generated a local Markdown report',
    'AI 修改失败': 'AI edit failed',
    'AI 返回的思维图无效': 'AI returned an invalid mind map',
    '请先输入修改要求': 'Please describe the change first',
    '修改中…': 'Applying…',
    'AI 正在修改当前思维图…': 'AI is editing the current mind map…',
    '修改已应用，可用撤销恢复': 'Changes applied; use undo to revert',
    '修改已应用': 'Changes applied',
    '修改失败：{msg}': 'Edit failed: {msg}',
    'AI 总结': 'AI summary',
    '正在总结…': 'Summarizing…',
    '复制总结': 'Copy summary',
    '没有生成总结': 'No summary generated',
    'AI 生成': 'AI generated',
    '本地整理': 'Local summary',
    '总结失败': 'Summary failed',
    '总结失败：{msg}': 'Summary failed: {msg}',
    '输入文字，AI 会在当前思维导图上自动完成新增、删除、引用和帖子内容更新。修改可直接撤销。':
      'Type text; AI adds, removes and references nodes and updates posts on the current map. Changes can be undone.',
    '例如：把功能节点整理成三组，并给用户节点补充一段帖子…':
      'e.g. group the feature nodes into three groups and add a post to the user node…',
    '应用修改': 'Apply changes',
    '快捷键：⌘Enter 应用': 'Shortcut: ⌘Enter to apply',
    '语言：English': '语言：English',
    'Language: 中文': 'Language: 中文',
    'Markdown 报告': 'Markdown report',
    '删除过滤条件': 'Remove filter',
    '删除过滤条件 {name}': 'Remove filter {name}',

    /* ---------------- admin dashboard (/admin) ---------------- */
    '管理后台': 'Admin',
    '管理后台：用户、文档与 AI 调用统计': 'Admin: users, documents and AI usage',
    '管理后台 · Nous Canvas': 'Admin · Nous Canvas',
    '返回画布': 'Back to canvas',
    '时间范围': 'Range',
    '近 7 天': 'Last 7 days',
    '近 30 天': 'Last 30 days',
    '近 90 天': 'Last 90 days',
    '用户总数': 'Users',
    '已验证': 'Verified',
    '未验证': 'Unverified',
    '试用沙盒': 'Trial sandboxes',
    '管理员': 'Admins',
    '近 7 天登录': 'Signed in (7d)',
    '文档总数': 'Documents',
    '快照总数': 'Snapshots',
    '图片总数': 'Images',
    '反馈总数': 'Feedback',
    'AI 调用总量': 'AI calls',
    '今日': 'Today',
    '失败': 'Failed',
    '消耗 token': 'Tokens',
    '输入': 'Input',
    '输出': 'Output',
    '平均耗时': 'Avg. latency',
    '磁盘空间': 'Disk space',
    '内存': 'Memory',
    'CPU 利用率': 'CPU usage',
    '访问量（PV）': 'Page views (PV)',
    '独立访客（UV）': 'Unique visitors (UV)',
    '总访问量': 'Total page views',
    '总独立访客': 'Total unique visitors',
    '窗口内 {n} 次 · 柱 PV · 线 UV': '{n} in range · bars PV, line UV',
    '已用': 'Used',
    '剩余': 'Free',
    '总容量': 'Total',
    '可用': 'Available',
    '核心数': 'Cores',
    '系统负载': 'Load',
    '1 / 5 / 15 分钟平均负载': 'Average load over 1 / 5 / 15 minutes',
    '用户增长（累计）': 'User growth (cumulative)',
    '文档活跃（累计，按最后修改）': 'Document activity (cumulative, by last edit)',
    '每日 AI 调用': 'AI calls per day',
    '每日访问量': 'Visits per day',
    'AI 调用明细': 'AI calls by feature',
    '功能类型': 'Feature',
    '调用次数': 'Calls',
    '还没有 AI 调用记录。': 'No AI calls recorded yet.',
    '数据生成于 {time}': 'Generated {time}',
    '窗口内新增 {n}': '+{n} in range',
    '窗口内改动 {n}': '{n} edited in range',
    '窗口内 {n} 次': '{n} in range',
    'AI 调用从 {time} 开始记录。': 'AI calls recorded since {time}.',
    '这台服务器还没有记录过 AI 调用。': 'This server has no AI call history yet.',
    '无法加载统计数据': 'Could not load the stats',
    '总结': 'Summary',
    '报告': 'Report',
    '文字转导图': 'Text to map',
    '修改文档': 'Edit document',
    '试用沙盒与未验证账号到期会自动删除，所以用户数量是当前存量；曲线按服务器本地日期汇总。':
      'Trial sandboxes and unverified accounts are deleted when they expire, so user counts are the current population; curves are grouped by the server\u2019s local date.',
    'AI 调用按功能记录次数、token 与耗时；上游未返回用量时 token 记为空。':
      'AI calls are logged per feature with token usage and latency; tokens stay empty when the upstream reports none.',
    '磁盘、内存与 CPU 是服务器当前值；磁盘统计数据目录所在分区，CPU 为短窗口采样。':
      'Disk, memory and CPU are current server readings; disk covers the data directory\u2019s filesystem and CPU is sampled over a short window.',
    '访问量按成功打开的前台页面计数；PV 是页面打开次数，UV 按匿名访客 cookie（只存哈希）每日去重。不含接口请求与静态资源；数据保留约 400 天。':
      'Page views count successfully opened pages. PV is the number of opens; UV is deduplicated per day by an anonymous visitor cookie (only its hash is stored). API calls and static assets are excluded. Data is kept for about 400 days.',
    '问题反馈': 'Feedback inbox',
    '按提交时间倒序。文档标题与页面地址是提交时记录的现场信息，文档删除后反馈仍保留。':
      'Newest first. The document title and page URL are captured when the form is submitted and are kept even after the document is deleted.',
    '还没有收到反馈。': 'No feedback yet.',
    '加载更多': 'Load more',
    '时间': 'Time',
    '账号': 'Account',
    '文档': 'Document',
    '页面': 'Page',
    '用户代理': 'User agent',
    '未关联文档': 'No document',
    '文档 ID': 'Document ID',
    '无法加载反馈': 'Could not load feedback',

    /* ---------------- admin user list ---------------- */
    '用户列表': 'Users',
    '按注册时间倒序。未验证账号到期会被自动删除；可以在这里为其补发验证邮件。':
      'Newest first. Unverified accounts are deleted when they expire; resend the verification email from here.',
    '用户名': 'Username',
    '邮箱': 'Email',
    '状态': 'Status',
    '注册时间': 'Registered',
    '最近登录': 'Last sign-in',
    '操作': 'Actions',
    '访客': 'Guest',
    '发送验证邮件': 'Send verification email',
    '发送中…': 'Sending…',
    '重新发送': 'Send again',
    '打开验证链接': 'Open verification link',
    '验证邮件已发送': 'Verification email sent',
    '验证邮件发送失败': 'Could not send the verification email',
    '对方已经验证邮箱': 'That account is already verified',
    '访客账号不能发送验证邮件': 'Guest accounts cannot receive a verification email',
    '还没有用户。': 'No users yet.',
    '上一页': 'Previous',
    '下一页': 'Next',
    '第 {page} / {pages} 页 · 共 {total} 个用户': 'Page {page} of {pages} · {total} users',
    '无法加载用户列表': 'Could not load the user list',

    /* ---------------- customer-facing errors / status ---------------- */
    '正在加载…': 'Loading…',
    '已删除': 'Deleted',
    '重新发送验证邮件': 'Resend verification email',
    '不含 {tag}': 'No {tag}',
    '邮箱或密码不正确': 'Incorrect email or password',
    '邮箱或用户名已被注册': 'That email or username is already registered',
    '用户名需为 2–32 个字符': 'Username must be 2–32 characters',
    '密码需为 8–200 位': 'Password must be 8–200 characters',
    '操作过于频繁，请稍后再试': 'Too many attempts; please try again later',
    '网络或服务异常，请稍后重试': 'Network or service problem; please try again later',
    '文档数量已达上限': 'You have reached the document limit',
    '快照数量已达上限': 'You have reached the snapshot limit',
    '图片太大，请压缩后再上传': 'That image is too large; please compress it and try again',
    '没有访问权限': 'You do not have access to this content',
    '试用模式不支持此操作，请先注册': 'This is not available in trial mode; sign up to use it',
    '操作失败，请稍后重试': 'That did not work; please try again later',
    '页面出现异常，请刷新重试；若持续出现请联系我们。': 'Something went wrong. Refresh the page; contact us if it keeps happening.',
    '邮件服务尚未配置，请联系管理员': 'Email is not configured yet; please contact the administrator',
    '服务器配置不完整，请联系管理员': 'The server is not fully configured; please contact the administrator'
  });
  var STORAGE_KEY = 'nouscanvas.lang';
  var LANG_COOKIE = 'nouscanvas_lang';
  var HTML_LANG = { zh: 'zh-CN', en: 'en' };

  function normalize(code) {
    if (!code) return null;
    var c = String(code).toLowerCase();
    if (c === 'zh' || c.indexOf('zh-') === 0 || c.indexOf('zh_') === 0) return 'zh';
    if (c === 'en' || c.indexOf('en-') === 0 || c.indexOf('en_') === 0) return 'en';
    return null;
  }

  function cookieValue() {
    var raw = '';
    try { raw = document.cookie || ''; } catch (e) { raw = ''; }
    var parts = raw.split(';');
    for (var i = 0; i < parts.length; i++) {
      var item = parts[i].trim();
      var eq = item.indexOf('=');
      if (eq > 0 && item.slice(0, eq) === LANG_COOKIE) {
        var value = item.slice(eq + 1);
        try { value = decodeURIComponent(value); } catch (e) {}
        return normalize(value);
      }
    }
    return null;
  }

  function writeLangCookie(lang) {
    try {
      var secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = LANG_COOKIE + '=' + lang + '; Path=/; SameSite=Lax; Max-Age=' + 365 * 24 * 3600 + secure;
    } catch (e) {}
  }

  function remember(lang) {
    writeLangCookie(lang);
    try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) {}
    return lang;
  }

  // Resolve the UI language: the visitor's saved choice (cookie, then legacy
  // localStorage which is migrated into the cookie), otherwise the browser's
  // language. URL query parameters are deliberately NOT a signal here.
  function detect() {
    var stored = cookieValue();
    if (stored) return stored;
    var saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) { saved = null; }
    if (saved === 'zh' || saved === 'en') {
      // Migrate a pre-cookie choice so the server renders matching pages too.
      writeLangCookie(saved);
      return saved;
    }
    var list = (navigator.languages && navigator.languages.length)
      ? navigator.languages
      : [navigator.language || navigator.userLanguage || ''];
    var detected = 'en';
    for (var i = 0; i < list.length; i++) {
      var hit = normalize(list[i]);
      if (hit) { detected = hit; break; }
    }
    // No explicit choice yet: auto-detect from the browser and pin it in the
    // cookie immediately, so later pages and visits stay consistent.
    writeLangCookie(detected);
    return detected;
  }

  var lang = detect();
  var DICT = lang === 'en' ? EN : null;

  // Shortcut hints are authored with macOS glyphs (⌘ / ⇧). Windows and Linux
  // users need the key names their keyboard actually prints, so rewrite the
  // glyphs in every displayed string when we are not on a Mac.
  var IS_MAC = (function () {
    try {
      var p = '';
      if (navigator.userAgentData && navigator.userAgentData.platform) p = navigator.userAgentData.platform;
      if (!p) p = navigator.platform || '';
      if (p) return /mac|iphone|ipad|ipod/i.test(p);
      // Some hardened browsers blank out platform; fall back to the UA string.
      return /mac os x|macintosh|iphone|ipad|ipod/i.test(navigator.userAgent || '');
    } catch (e) { return false; }
  })();

  function platformKeys(text) {
    if (IS_MAC || typeof text !== 'string') return text;
    if (text.indexOf('⌘') === -1 && text.indexOf('⇧') === -1) return text;
    return text
      .replace(/⇧⌘/g, 'Ctrl+Shift+')
      .replace(/⌘⇧/g, 'Ctrl+Shift+')
      .replace(/⌘/g, 'Ctrl+')
      .replace(/⇧/g, 'Shift+');
  }
  // Exposed so callers can build key hints without going through T().
  window.MMI18N_PLATFORM = { isMac: IS_MAC, keys: platformKeys };

  function interpolate(text, vars) {
    if (!vars) return text;
    return String(text).replace(/\{(\w+)\}/g, function (m, key) {
      return Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : m;
    });
  }

  // Translate one source string. Missing entries fall back to the source.
  // A value may be an array [plural, singular]; the singular form is used when
  // the caller passes { n: 1 } (English "1 node" vs "2 nodes").
  function T(text, vars) {
    if (text == null) return '';
    var out = text;
    if (DICT && Object.prototype.hasOwnProperty.call(DICT, text)) {
      out = DICT[text];
      if (Array.isArray(out)) {
        var count = vars ? Number(vars.n) : NaN;
        out = (count === 1) ? out[1] : out[0];
      }
    }
    return platformKeys(interpolate(out, vars));
  }

  // Translate the static markup once at load. Elements carry their Chinese
  // source text in data attributes so no separate key list is needed.
  function apply(root) {
    root = root || document;
    var els = root.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) els[i].textContent = T(els[i].getAttribute('data-i18n'));
    els = root.querySelectorAll('[data-i18n-title]');
    for (var j = 0; j < els.length; j++) els[j].title = T(els[j].getAttribute('data-i18n-title'));
    els = root.querySelectorAll('[data-i18n-placeholder]');
    for (var k = 0; k < els.length; k++) els[k].placeholder = T(els[k].getAttribute('data-i18n-placeholder'));
    els = root.querySelectorAll('[data-i18n-aria]');
    for (var n = 0; n < els.length; n++) els[n].setAttribute('aria-label', T(els[n].getAttribute('data-i18n-aria')));
    els = root.querySelectorAll('[data-i18n-content]');
    for (var m = 0; m < els.length; m++) els[m].setAttribute('content', T(els[m].getAttribute('data-i18n-content')));
  }

  function setLanguage(next) {
    if (next !== 'zh' && next !== 'en') return;
    if (next === lang) return;
    remember(next);
    // Reload so the static markup is re-translated with the saved choice.
    location.reload();
  }

  // The document head hides the body while the Chinese source markup is on
  // screen; once translations are applied the page can be revealed. A timeout
  // in the head and a <noscript> style cover a missing/broken script.
  function reveal() {
    var root = document.documentElement;
    if (root.classList) root.classList.remove('i18n-pending');
  }

  document.documentElement.lang = HTML_LANG[lang] || lang;
  window.MMI18N = {
    lang: lang,
    t: T,
    apply: apply,
    setLanguage: setLanguage,
    toggle: function () { setLanguage(lang === 'en' ? 'zh' : 'en'); }
  };
  window.T = T;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { apply(document); reveal(); });
  } else {
    apply(document);
    reveal();
  }
})();
