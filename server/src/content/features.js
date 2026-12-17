// Catalog of product features used by the public SEO pages (/features and
// /features/:slug) as well as the landing page cards. Every string is authored
// in both languages and rendered on the server, so crawlers receive complete
// HTML in the visitor's language without needing JavaScript.
import { ILLUSTRATIONS } from './feature-illustrations.js';

export const FEATURES = [
  {
    slug: 'keyboard',
    icon: '✎',
    title: { zh: '键盘就能画完一张图', en: 'Draw a whole mind map from the keyboard' },
    summary: {
      zh: 'Tab 加子节点、Enter 加同级，选中即改名；拖动、框选、复制整棵子树，全程双手不离键盘。',
      en: 'Tab adds a child, Enter adds a sibling, type to rename; drag, marquee-select and copy whole subtrees without ever leaving the keyboard.'
    },
    intro: {
      zh: 'Nous Canvas 把画思维导图最常用的动作都放到了键盘上。从写下中心主题开始，到拆出几十个分支、调整顺序、收起展开，你几乎不需要碰鼠标，思路不会被操作打断。所有快捷键在菜单和右键菜单里都能直接看到，随时可查。',
      en: 'Nous Canvas puts the actions you use most while mapping onto the keyboard. From typing the central topic to splitting out dozens of branches, reordering and collapsing them, you barely need the mouse, so your train of thought is never interrupted. Every shortcut is listed in the menus and context menus for quick reference.'
    },
    illustration: ILLUSTRATIONS.keyboard,
    caption: { zh: 'Tab / Enter / F2 与撤销快捷键配合，连续成图不打断思路', en: 'Tab, Enter, F2 and undo work together so you can keep mapping without breaking flow' },
    features: [
      { title: { zh: 'Tab 新增子节点', en: 'Tab adds a child node' }, text: { zh: '选中任意节点按 Tab 立刻向下展开一层，Enter 在当前层追加同级节点。', en: 'Press Tab on any node to add a child one level down; press Enter to append a sibling at the same level.' } },
      { title: { zh: 'F2 就地重命名', en: 'F2 renames in place' }, text: { zh: '选中即改，输入完回车确认；Esc 取消，不打断已有结构。', en: 'Type directly over the selected node and press Enter to confirm, or Esc to cancel without touching the structure.' } },
      { title: { zh: '框选、拖动与整棵子树操作', en: 'Marquee, drag and subtree editing' }, text: { zh: '框选多个节点一起拖动或删除，复制粘贴会带走整棵子树；每一步都能撤销重做。', en: 'Marquee-select several nodes to drag or delete together, copy and paste entire subtrees, and undo or redo every step.' } },
      { title: { zh: '搜索定位与快捷菜单', en: 'Search and quick menus' }, text: { zh: '⌘F / Ctrl+F 搜索节点并定位；右键菜单与工具栏按钮都会标注对应快捷键。', en: 'Find nodes with ⌘F / Ctrl+F, and see the matching shortcut on every context-menu item and toolbar button.' } }
    ],
    scenarios: [
      { title: { zh: '会议记录快速成图', en: 'Turning meeting notes into a map' }, text: { zh: '一边听一边用 Tab / Enter 记录要点和分支，会议结束就已是一张结构清晰的纪要导图。', en: 'Capture points and branches with Tab and Enter while listening; by the end of the meeting you already have a clearly structured map.' } },
      { title: { zh: '个人头脑风暴', en: 'Solo brainstorming' }, text: { zh: '想到哪写到哪，先铺开再整理，速度优先，不会被鼠标操作拖慢。', en: 'Write as ideas come, spread them out first and organize later, with speed that mouse-driven tools cannot match.' } },
      { title: { zh: '拆解提纲与周计划', en: 'Outlines and weekly plans' }, text: { zh: '把目标一层层拆成任务节点，配合折叠只展开当前关注的分支。', en: 'Break goals into task nodes layer by layer and collapse branches to focus on what matters now.' } }
    ],
    advantages: [
      { title: { zh: '速度快', en: 'Fast by design' }, text: { zh: '高频操作全部键盘可达，成图速度接近打字速度。', en: 'Every high-frequency action is keyboard-reachable, so mapping feels almost as fast as typing.' } },
      { title: { zh: '结构清晰', en: 'Clean structure' }, text: { zh: '节点、父子层级与顺序有明确操作语义，不容易画乱。', en: 'Nodes, parent-child levels and ordering have explicit actions, so maps stay tidy.' } },
      { title: { zh: '上手成本低', en: 'Easy to learn' }, text: { zh: '只有几个核心快捷键，菜单里随时可见，记住即可受益。', en: 'Only a handful of core shortcuts, always visible in the menus, deliver immediate benefit.' } }
    ]
  },
  {
    slug: 'collaboration',
    icon: '⇄',
    title: { zh: '实时协作，不互相覆盖', en: 'Real-time collaboration that never overwrites' },
    summary: {
      zh: '多人同时编辑同一张图，改动实时合并；断线重连自动同步，还能看到谁正在看哪个节点。',
      en: 'Several people edit the same map at once, changes merge in real time, reconnecting syncs automatically, and you can see who is looking at which node.'
    },
    intro: {
      zh: '把链接发给同事，对方打开就能一起改。Nous Canvas 的实时层基于 CRDT 设计：每个人的改动都会即时合并到其他人屏幕上，并发编辑不会互相覆盖；网络抖动或短暂离线后重新连上，也会自动把双方改动合并回来。',
      en: 'Share a link and colleagues can open the same map and edit it together. The realtime layer is built on CRDTs: every change merges onto everyone else’s screen, concurrent edits never overwrite each other, and after a flaky connection or short offline period changes merge back automatically on reconnect.'
    },
    illustration: ILLUSTRATIONS.collaboration,
    caption: { zh: '多人光标与选中高亮实时可见，改动自动合并', en: 'Collaborator cursors and selections are visible in real time while edits merge automatically' },
    features: [
      { title: { zh: '实时同步', en: 'Live sync' }, text: { zh: '新增、改名、移动、帖子内容等改动毫秒级同步，无需手动保存或刷新。', en: 'New nodes, renames, moves and note edits sync within milliseconds — no manual save or refresh.' } },
      { title: { zh: '并发不覆盖', en: 'Conflict-free merging' }, text: { zh: 'CRDT 合并保证多人同时编辑同一区域也不会丢失任何一方的改动。', en: 'CRDT merging ensures concurrent edits in the same area lose nobody’s work.' } },
      { title: { zh: '在线状态与焦点高亮', en: 'Presence and focus highlights' }, text: { zh: '能看到谁在线、谁选中了哪个节点，讨论时不会指错地方。', en: 'See who is online and which node they have selected, so discussions always point at the same thing.' } },
      { title: { zh: '断线重连自动合并', en: 'Reconnect and merge' }, text: { zh: '网络恢复后自动重连并同步离线期间的改动，不需要重新整理。', en: 'When the network returns the client reconnects and merges offline edits automatically.' } }
    ],
    scenarios: [
      { title: { zh: '团队远程共创', en: 'Remote team co-creation' }, text: { zh: '产品、设计、研发在同一张图上拆需求、列风险、排优先级，各自补充不打架。', en: 'Product, design and engineering break down requirements, list risks and prioritize on one map at the same time.' } },
      { title: { zh: '客户或同事评审', en: 'Reviews with clients or peers' }, text: { zh: '评审时一边讨论一边改图，意见当场落到节点和笔记里，不再需要会后追改。', en: 'Edit during the review itself so feedback lands directly in nodes and notes instead of a follow-up pass.' } },
      { title: { zh: '头脑风暴工作坊', en: 'Brainstorming workshops' }, text: { zh: '多人同时往画布上贴想法，主持人随后整理归类，效率远高于轮流发言记录。', en: 'Everyone adds ideas to the canvas simultaneously while the facilitator clusters them afterwards.' } }
    ],
    advantages: [
      { title: { zh: '省去来回传文件', en: 'No more file ping-pong' }, text: { zh: '一张图一个版本，不再出现「最终版-改3」这类副本。', en: 'One map, one version — no more “final-v3” copies.' } },
      { title: { zh: '不丢改动', en: 'No lost edits' }, text: { zh: '并发合并与断线重连机制保证每份贡献都被保留。', en: 'Conflict-free merging plus reconnection keeps every contribution.' } },
      { title: { zh: '沟通更直接', en: 'Clearer communication' }, text: { zh: '焦点与选中同步，远程讨论能准确指向同一个节点。', en: 'Synchronized focus and selection let remote discussions point at the exact same node.' } }
    ]
  },
  {
    slug: 'clients',
    icon: '📱',
    title: { zh: '手机、平板、桌面，打开就能用', en: 'Phone, tablet or desktop — just open it' },
    summary: {
      zh: '同一个网址自动适配不同设备：桌面用键盘与 Office 风格功能区高效成图，手机和平板用触控菜单、快捷条与手势随时查看和编辑，改动实时同步。',
      en: 'One URL adapts to every device: keyboard and an Office-style ribbon on desktop, touch menus, a quick bar and gestures on phone and tablet — with edits syncing live between them.'
    },
    intro: {
      zh: 'Nous Canvas 是运行在浏览器里的应用，不需要安装客户端。在电脑上打开，你可以用键盘、鼠标和完整的功能区快速画图；在手机或平板上打开同一个链接，界面会自动切换为触控布局：顶部「≡」分级菜单、选中节点后的快捷操作条、适合手指点击的按钮与面板，以及手势缩放和拖动。两端打开的是同一张实时同步的图：通勤路上用手机补充想法，回到工位在电脑上继续整理，不用导出导入，也不用维护多份文件。',
      en: 'Nous Canvas runs in the browser, so there is nothing to install. On a computer you draw with the keyboard, mouse and the full ribbon; open the same link on a phone or tablet and the interface switches to a touch layout: a tiered “≡” menu at the top, a quick action bar for the selected node, finger-sized buttons and panels, plus pinch zoom and drag gestures. Both devices open the same live map: add ideas on your phone during a commute, then keep organizing on your desktop when you are back — no exports, imports or duplicate files.'
    },
    illustration: ILLUSTRATIONS.clients,
    caption: { zh: '桌面、平板、手机通过同一链接实时同步同一张导图', en: 'Desktop, tablet and phone stay in sync on the same map through one URL' },
    features: [
      { title: { zh: '同一链接，自动适配', en: 'One link, adapts automatically' }, text: { zh: '根据屏幕宽度与指针类型自动切换桌面或触控界面，桌面和平板共用同一份数据与 URL。', en: 'The interface switches between desktop and touch layouts based on screen width and pointer type, sharing one data set and URL.' } },
      { title: { zh: '桌面端完整效率', en: 'Full desktop efficiency' }, text: { zh: 'Office 风格功能区、快捷键、右键菜单、框选与拖动，适合长时间整理大型导图。', en: 'An Office-style ribbon, shortcuts, context menus, marquee selection and dragging suit long sessions on large maps.' } },
      { title: { zh: '移动端触控布局', en: 'Touch-first mobile layout' }, text: { zh: '顶部「≡」分级菜单、底部快捷操作条和大尺寸触控目标，只保留核心操作，不挤占画布。', en: 'A tiered “≡” menu, bottom quick-action bar and large touch targets keep only essential controls without crowding the canvas.' } },
      { title: { zh: '实时同步，无缝接力', en: 'Realtime handoff across devices' }, text: { zh: '手机和电脑同时打开同一张图，改动实时合并；登录同一账号，随开随改。', en: 'Open the same map on phone and desktop at once and edits merge live; sign in with the same account and pick up anywhere.' } }
    ],
    scenarios: [
      { title: { zh: '通勤外出随手记录', en: 'Capturing ideas on the go' }, text: { zh: '路上用手机打开链接，把临时想法挂到对应分支下，回到电脑再继续细化整理。', en: 'Jot down thoughts on your phone under the right branch while out, then refine them on your desktop.' } },
      { title: { zh: '会议与混合协作', en: 'Meetings and hybrid collaboration' }, text: { zh: '平板上查看、批注和勾选，电脑上汇总成完整方案，现场和远程同事看到的是同一张图。', en: 'Review and annotate on a tablet while aggregating the plan on a laptop; in-room and remote colleagues see the same map.' } },
      { title: { zh: '多设备随时切换', en: 'Switching between devices' }, text: { zh: '公司电脑、家里电脑和手机用同一个账号打开同一个网址，进度自动保存与同步。', en: 'Use the same account and URL on work laptop, home computer and phone; progress saves and syncs automatically.' } }
    ],
    advantages: [
      { title: { zh: '无需安装与更新', en: 'No installs or updates' }, text: { zh: '浏览器打开即用，桌面、平板、手机始终运行同一版本。', en: 'Open it in a browser; desktop, tablet and phone always run the same version.' } },
      { title: { zh: '各得其所的交互', en: 'The right UI for each device' }, text: { zh: '桌面侧重键盘效率，移动端侧重触控与屏幕空间，自动切换不用设置。', en: 'Desktop emphasizes keyboard speed while mobile emphasizes touch and screen space, switching with no configuration.' } },
      { title: { zh: '一个账号，多处接力', en: 'One account, seamless handoff' }, text: { zh: '实时保存与协同让手机上的补充立刻出现在电脑上，减少重复劳动。', en: 'Live saving and sync bring phone edits straight to your desktop, cutting duplicate work.' } }
    ]
  },
  {
    slug: 'api',
    icon: '🔌',
    title: { zh: '开放 HTTP API，方便与其他系统对接', en: 'Open HTTP API for easy system integration' },
    summary: {
      zh: '提供 JSON HTTP API：整篇读取或替换文档内容，按节点增删改，支持标签、引用和帖子；写入与编辑器走同一条通道，改动实时可见。',
      en: 'A JSON HTTP API to read or replace document content and add, edit or delete nodes with tags, references and notes; writes share the editor’s path so changes appear live.'
    },
    intro: {
      zh: '当导图需要和工单系统、脚本、CI 或内部工具联动时，Nous Canvas 提供面向自动化的 HTTP API。除了整篇文档的读取与替换，还提供节点级 CRUD 接口，可以只新增一个节点、修改文字或帖子、调整位置、维护标签与引用，不必整份覆盖。接口沿用账号会话与文档成员权限，返回统一的 JSON 与错误码；写入会经过与编辑器相同的校验、持久化和广播流程，在线协作者立刻就能看到。',
      en: 'When maps need to connect with ticketing systems, scripts, CI or internal tools, Nous Canvas offers an HTTP API built for automation. Beyond reading and replacing a whole document, node-level CRUD lets you add a single node, edit its text or notes, move it and maintain tags and references without overwriting everything. Endpoints reuse account sessions and document membership permissions, return consistent JSON and error codes, and writes pass through the same validation, persistence and broadcast path as the editor so online collaborators see changes immediately.'
    },
    illustration: ILLUSTRATIONS.api,
    caption: { zh: '真实运行示例：curl 在 n1 下新增带 api 标签的 API spec 节点，右侧编辑器画布随即显示该节点', en: 'A real run: curl adds the API spec node with tag api under n1, and the editor canvas on the right shows it immediately' },
    features: [
      { title: { zh: '整篇读写', en: 'Whole-document access' }, text: { zh: 'GET / PUT /api/documents/:docId/content：适合备份、迁移或一次性生成整张导图。', en: 'GET / PUT /api/documents/:docId/content for backups, migrations or generating a complete map in one call.' } },
      { title: { zh: '节点级 CRUD', en: 'Node-level CRUD' }, text: { zh: '按节点新增、修改、移动或删除子树，可设置 parentId、text、post、tags、refs、collapsed 与 index，细粒度更新不覆盖整篇。', en: 'Add, update, move or delete subtrees by node, setting parentId, text, post, tags, refs, collapsed and index for granular updates without overwriting the document.' } },
      { title: { zh: '文档与快照接口', en: 'Documents, members and snapshots' }, text: { zh: '创建、重命名、删除文档，管理成员与邀请，创建、读取或恢复快照，都能通过 API 完成。', en: 'Create, rename and delete documents, manage members and invites, and create, read or restore snapshots through the API.' } },
      { title: { zh: '统一 JSON 与错误码', en: 'Consistent JSON and error codes' }, text: { zh: '成功返回 { ok, ... }，失败返回 { error, code } 与对应的 400 / 404 / 409 / 413 状态码，脚本容易判断与重试。', en: 'Success responses return { ok, ... }; failures return { error, code } with matching 400 / 404 / 409 / 413 status codes for easy handling and retries.' } }
    ],
    scenarios: [
      { title: { zh: '工单与需求同步', en: 'Syncing tickets and requests' }, text: { zh: '外部系统新建工单时自动在对应分支下增加节点，关闭后更新状态标签，进度图始终最新。', en: 'When an external system creates a ticket, add a node under the right branch automatically; update its status tag on close so the map stays current.' } },
      { title: { zh: '脚本与自动化导入', en: 'Scripts and automated imports' }, text: { zh: '用脚本把 Markdown、表格或日志批量转成节点导入，或定时读取文档内容做归档与报表。', en: 'Use scripts to import Markdown, spreadsheets or logs as nodes in bulk, or read document content on a schedule for archives and reports.' } },
      { title: { zh: '内部工具与搜索集成', en: 'Internal tools and search' }, text: { zh: '内部看板、搜索或 AI 工具读取图结构与帖子内容，并把汇总结果写回指定节点。', en: 'Internal dashboards, search or AI tools read map structure and notes, then write summaries back into specific nodes.' } }
    ],
    advantages: [
      { title: { zh: '接入成本低', en: 'Low integration cost' }, text: { zh: '纯 HTTP + JSON，无需安装 SDK，任何语言都能调用；整篇与节点级接口按场景选择。', en: 'Plain HTTP and JSON with no SDK required — call it from any language and pick whole-document or node-level endpoints as needed.' } },
      { title: { zh: '改动实时可见', en: 'Writes show up live' }, text: { zh: 'API 写入与编辑器共用持久化和广播路径，在线成员无需刷新即可看到变化。', en: 'API writes share persistence and broadcast with the editor, so online members see changes without refreshing.' } },
      { title: { zh: '权限与校验一致', en: 'Same permissions and validation' }, text: { zh: '沿用账号会话与文档成员权限，不绕过访问控制；写入同样受节点上限、文档大小与限流保护。', en: 'Reuses account sessions and document membership permissions without bypassing access control; writes are protected by node limits, document size and rate limits.' } }
    ]
  },
  {
    slug: 'notes',
    icon: '📝',
    title: { zh: '每个节点都是一篇笔记', en: 'Every node is a full note' },
    summary: {
      zh: '节点标题只是提纲，右键「编辑帖子」可写排版、表格、代码、图片与公式，大纲与长文合二为一。',
      en: 'A node title is just the outline label; open its note to write rich text, tables, code, images and formulas — outline and long-form docs in one place.'
    },
    intro: {
      zh: '思维导图擅长梳理结构，但很多节点背后需要更完整的说明。Nous Canvas 让每个节点都能展开成一篇帖子：支持标题、加粗、列表、表格、代码块、图片与数学公式，既保留导图的全局视角，又能承载方案、笔记和资料原文。',
      en: 'Mind maps are great for structure, but many nodes need proper detail behind them. In Nous Canvas every node expands into a note: headings, bold text, lists, tables, code blocks, images and math formulas. Keep the big picture of the map while holding full proposals, notes and source material.'
    },
    illustration: '<img class="fp-shot" src="/feature-assets/notes-editor.png" alt="Nous Canvas note editor showing a node note with headings, bold text, inline code, a list, a table and a code block">',
    caption: { zh: '真实编辑器截图：节点笔记支持标题、加粗、行内代码、列表、表格与代码块', en: 'Real editor screenshot: a node note with headings, bold text, inline code, lists, a table and a code block' },
    features: [
      { title: { zh: '所见即所得的排版', en: 'WYSIWYG formatting' }, text: { zh: '工具栏与斜杠菜单可快速插入标题、加粗、斜体、引用、分割线、有序/无序列表与任务列表，排版所见即所得。', en: 'Use the toolbar or slash menu to insert headings, bold, italic, quotes, dividers, ordered/unordered lists and task lists — what you see is what you get.' } },
      { title: { zh: '粘贴或插入图片', en: 'Paste or insert images' }, text: { zh: '直接粘贴或插入图片，自动上传并作为文档附件保存；图片按文档成员鉴权访问，单张最大 10 MB（试用沙盒会提示注册后使用）。', en: 'Paste or insert images and they upload automatically as document attachments, access-controlled by document membership, up to 10 MB each (the trial sandbox asks you to sign up).' } },
      { title: { zh: 'LaTeX 数学公式', en: 'LaTeX math formulas' }, text: { zh: '支持行内与块级 LaTeX 公式，由 KaTeX 渲染；复杂度分析、推导过程和数学记号可以直接写进笔记。', en: 'Inline and block LaTeX formulas rendered with KaTeX let you write complexity analysis, derivations and math notation directly in the note.' } },
      { title: { zh: '代码块与表格', en: 'Code blocks and tables' }, text: { zh: '带语法高亮与行号的代码块，以及可编辑行列的表格，适合记录接口示例、方案对比表和开发笔记。', en: 'Syntax-highlighted code blocks with line numbers plus editable tables suit API samples, comparison tables and technical notes.' } }
    ],
    scenarios: [
      { title: { zh: '项目方案与需求拆解', en: 'Proposals and requirements breakdown' }, text: { zh: '上层节点看结构，点开节点读细节：背景、方案对比表、接口定义都能直接写在对应位置。', en: 'The top level shows structure; open a node for background, comparison tables and API details right where they belong.' } },
      { title: { zh: '学习笔记与知识库', en: 'Study notes and knowledge bases' }, text: { zh: '一门课、一本书或一个技术主题做成一张图，每个节点下记录要点、公式和代码示例。', en: 'Map a course, book or technical topic and record key points, formulas and code samples under each node.' } },
      { title: { zh: '调研资料整理', en: 'Research and source collection' }, text: { zh: '把链接、截图与摘录贴进节点帖子，结构化的同时保留原始信息。', en: 'Paste links, screenshots and excerpts into node notes to keep structure and source material together.' } }
    ],
    advantages: [
      { title: { zh: '大纲与长文一体', en: 'Outline and long-form in one' }, text: { zh: '不用在导图工具和文档工具之间来回切换，结构直接承载内容。', en: 'No switching between a mapping tool and a document tool; the structure carries the content.' } },
      { title: { zh: '信息不分散', en: 'Nothing scattered' }, text: { zh: '细节挂在对应节点下，团队查找时不需要猜去哪份文档里翻。', en: 'Details live under the right node, so people never have to guess which document holds them.' } },
      { title: { zh: '可复用可导出', en: 'Reusable and exportable' }, text: { zh: '帖子内容可被引用共享、被 AI 汇总成完整报告，减少重复撰写。', en: 'Notes can be shared through references and assembled by AI into full reports, cutting duplicate writing.' } }
    ]
  },
  {
    slug: 'references',
    icon: '🔗',
    title: { zh: '引用节点：一处修改，处处同步', en: 'Reference nodes: change once, update everywhere' },
    summary: {
      zh: '同一个节点可以被多个位置引用为虚线 ↗ 实例；修改原节点，所有引用处同步更新，适合复用公共结论、术语和子方案。',
      en: 'The same node can be referenced from many places as dashed ↗ instances; edit the original and every reference updates — ideal for shared conclusions, glossary terms and sub-plans.'
    },
    intro: {
      zh: '当同一份内容需要出现在多个分支里时，复制粘贴很快就会失控：改了一处，忘了另一处。Nous Canvas 的引用节点让你在任意节点下按 Shift+Tab（或点工具栏「引用」）挂载已有节点的引用实例——它以虚线 ↗ 显示，和原节点共享同一份数据。改原节点，所有引用处即时同步；改任意引用实例，原节点也会一起更新。',
      en: 'When the same content belongs in several branches, copy-paste quickly gets out of hand: you update one copy and forget another. Reference nodes let you press Shift+Tab (or click Reference in the toolbar) on any node to attach an existing node as a reference instance — shown with a dashed ↗ and sharing the same underlying data. Edit the original and every reference updates instantly; edit any reference and the original updates too.'
    },
    illustration: ILLUSTRATIONS.references,
    caption: { zh: '同一节点在多处显示为虚线 ↗ 引用实例，内容保持单一来源', en: 'One node appears in multiple places as dashed ↗ reference instances, keeping a single source of truth' },
    features: [
      { title: { zh: 'Shift+Tab 添加引用子节点', en: 'Shift+Tab adds a reference child' }, text: { zh: '选中节点后按 Shift+Tab 或点击工具栏「引用」，在弹窗中选择要引用的现有节点。', en: 'Select a node and press Shift+Tab or click Reference in the toolbar, then pick an existing node in the dialog.' } },
      { title: { zh: '一处修改，处处同步', en: 'One edit, everywhere in sync' }, text: { zh: '引用实例与原节点共享内容：改名、改帖子、增删子树都会同步到所有位置。', en: 'Reference instances share content with the original: renames, note edits and subtree changes propagate everywhere.' } },
      { title: { zh: '虚线 ↗ 清晰标识', en: 'Dashed ↗ markers' }, text: { zh: '引用实例在画布上以虚线箭头标记，一眼区分「原节点」与「引用处」，不会混淆。', en: 'Reference instances are marked with a dashed arrow so you can tell an original from a reference at a glance.' } },
      { title: { zh: '防环校验与历史统计', en: 'Cycle protection and history stats' }, text: { zh: '不能把节点引用到自己的子孙下，避免出现死循环；历史快照里还会单独统计引用变化。', en: 'A node cannot be referenced under its own descendants, preventing cycles; snapshots also report reference changes separately.' } }
    ],
    scenarios: [
      { title: { zh: '公共术语与定义复用', en: 'Shared glossary and definitions' }, text: { zh: '把术语表、指标口径或设计规范集中写在一个节点里，各方案分支直接引用，口径改一次全图生效。', en: 'Write the glossary, metric definitions or design rules once and reference them from every branch — update once and the whole map follows.' } },
      { title: { zh: '同一子方案用于多个分支', en: 'Reusing a sub-plan across branches' }, text: { zh: '多个项目都要复用同一套上线流程或风险清单时，引用同一节点，避免维护多份副本。', en: 'When several projects reuse the same launch checklist or risk list, reference one node instead of maintaining copies.' } },
      { title: { zh: '交叉引用的知识网络', en: 'Cross-linked knowledge networks' }, text: { zh: '学习笔记或需求文档里，在相关节点下挂上引用，方便顺着结构跳转阅读同一主题的不同侧面。', en: 'In study notes or requirement docs, attach references under related nodes so one topic can be read from multiple angles.' } }
    ],
    advantages: [
      { title: { zh: '消除重复内容', en: 'No duplicate content' }, text: { zh: '同一份信息只维护一处，减少「改了 A 忘了 B」的错误。', en: 'Maintain information in one place and stop fixing A while forgetting B.' } },
      { title: { zh: '单一事实来源', en: 'Single source of truth' }, text: { zh: '团队始终看到最新、一致的版本，引用无论出现在多少位置都指向同一数据。', en: 'Teams always see the latest consistent version, no matter how many places reference it.' } },
      { title: { zh: '多视角复用', en: 'Reuse from many angles' }, text: { zh: '同一节点可以同时出现在不同分支与不同层级，结构灵活且内容不分裂。', en: 'One node can appear in different branches and levels, keeping structure flexible without splitting content.' } }
    ]
  },
  {
    slug: 'history',
    icon: '🕘',
    title: { zh: '历史随时回看', en: 'Look back at any version' },
    summary: {
      zh: '给图留快照，翻看任意历史版本，对比结构增删与帖子行级差异，需要时可以恢复旧版本。',
      en: 'Save snapshots of a map, browse any past version, diff structural additions and removals plus line-level note changes, and restore when needed.'
    },
    intro: {
      zh: '方案会被反复修改，但「上周那版是怎么写的」往往很难找回。Nous Canvas 的历史快照把整张图在某一刻的结构、节点文字、帖子、标签与引用完整保存下来。你可以随时翻看任意快照，看到它与当前版本的差异，必要时一键恢复，恢复前也会再次确认。',
      en: 'Maps get revised repeatedly, and the version from last week is often impossible to recover. History snapshots preserve the complete state of a map at a moment in time — structure, node text, notes, tags and references. Browse any snapshot, see how it differs from the current version, and restore it with one click after confirming.'
    },
    illustration: ILLUSTRATIONS.history,
    caption: { zh: '快照时间线 + 结构与帖子差异对比，改动一目了然', en: 'A snapshot timeline plus structural and note diffs makes every change clear' },
    features: [
      { title: { zh: '手动快照', en: 'Manual snapshots' }, text: { zh: '在重要节点给整张图拍个快照并写备注，之后随时可以回到这个状态。', en: 'Capture the whole map at milestones with a note, and return to that state later.' } },
      { title: { zh: '只读预览历史版本', en: 'Read-only snapshot preview' }, text: { zh: '在历史面板中打开快照即可预览当时的完整画布，不会影响正在编辑的内容。', en: 'Open a snapshot in the history panel to preview that full canvas without affecting live editing.' } },
      { title: { zh: '结构与帖子行级对比', en: 'Structure and line-level note diffs' }, text: { zh: '对比快照与当前版本：节点新增/删除/改名/移动，帖子逐行增删改，引用与标签变化单独列出。', en: 'Compare a snapshot with the current map: added, removed, renamed and moved nodes, line-by-line note changes, plus reference and tag changes.' } },
      { title: { zh: '一键恢复', en: 'One-click restore' }, text: { zh: '确认后把图恢复为快照版本，恢复结果同步给所有在线协作者。', en: 'Confirm to restore the map to that snapshot; the result syncs to all online collaborators.' } }
    ],
    scenarios: [
      { title: { zh: '方案评审回顾', en: 'Reviewing proposal changes' }, text: { zh: '评审前对比上一次快照，快速说清楚这段时间方案改了什么、为什么改。', en: 'Before a review, diff against the previous snapshot to explain what changed and why.' } },
      { title: { zh: '误操作回滚', en: 'Rolling back mistakes' }, text: { zh: '批量删除或改乱了结构，可以回到之前的快照，不再靠记忆手工修复。', en: 'Recover from bulk deletions or messy edits by returning to an earlier snapshot instead of fixing by hand.' } },
      { title: { zh: '版本归档与复盘', en: 'Archiving and retrospectives' }, text: { zh: '项目每个阶段留一个快照，复盘时逐版对照，保留完整的决策轨迹。', en: 'Save a snapshot at each project stage and compare versions during retrospectives.' } }
    ],
    advantages: [
      { title: { zh: '安心编辑', en: 'Edit with confidence' }, text: { zh: '知道随时可以回看和恢复，修改大结构时不再犹犹豫豫。', en: 'Knowing you can always look back and restore makes bold restructuring less stressful.' } },
      { title: { zh: '变更清晰可查', en: 'Clear change history' }, text: { zh: '差异对比比记忆可靠，谁在什么时候改了什么一目了然。', en: 'Diffs are more reliable than memory and show exactly what changed between versions.' } },
      { title: { zh: '恢复有保障', en: 'Safe restore' }, text: { zh: '恢复前二次确认并提示先保存当前快照，避免误覆盖。', en: 'Restores require confirmation and prompt you to snapshot the current version first, avoiding accidental overwrites.' } }
    ]
  },
  {
    slug: 'ai',
    icon: '✨',
    title: { zh: 'AI 帮你整理', en: 'Let AI organize it for you' },
    summary: {
      zh: '一键总结、生成报告、把一段文字变成导图，或用一句话让它直接改这张图。',
      en: 'Summarize in one click, generate a report, turn a block of text into a map, or describe a change in one sentence and let AI apply it.'
    },
    intro: {
      zh: '想到的内容往往是零散的，整理成结构最费时间。Nous Canvas 的 AI 面板围绕真实绘图场景提供四种能力：总结当前图、生成 Markdown 报告、把文字转成思维导图、用自然语言直接修改当前图。生成报告不会改动文档，改图操作会直接应用并可用撤销恢复，结果不满意随时回退。',
      en: 'Ideas rarely arrive organized, and structuring them takes time. The AI panel in Nous Canvas covers four real mapping tasks: summarize the current map, generate a Markdown report, turn text into a mind map, and edit the current map from a natural-language request. Reports never touch the document, edits apply directly and can be undone, and you can roll back anything you do not like.'
    },
    illustration: ILLUSTRATIONS.ai,
    caption: { zh: '把零散文字交给 AI，自动整理成结构化思维导图', en: 'Hand scattered text to AI and get a structured mind map back' },
    features: [
      { title: { zh: '一键总结', en: 'One-click summary' }, text: { zh: '提取全图结构、节点与帖子要点，快速产出可读的摘要。', en: 'Extract the structure, nodes and key points from notes to produce a readable summary quickly.' } },
      { title: { zh: '生成 Markdown 报告', en: 'Markdown reports' }, text: { zh: '根据当前图生成完整报告，完整提取节点、帖子、引用与标签，且不会改动原文档。', en: 'Generate a full report from the map, including nodes, notes, references and tags, without modifying the document.' } },
      { title: { zh: '文字生成思维导图', en: 'Text to mind map' }, text: { zh: '粘贴一段会议记录或文章段落，AI 自动提炼层级并生成节点结构。', en: 'Paste meeting notes or an article and AI extracts a hierarchy of nodes for you.' } },
      { title: { zh: '一句话改图', en: 'Edit with one sentence' }, text: { zh: '用自然语言描述增删改，AI 在当前图上完成新增、删除、引用和帖子内容更新，可撤销。', en: 'Describe additions, deletions or edits in plain language and AI applies them to the current map, with undo support.' } }
    ],
    scenarios: [
      { title: { zh: '会议记录摘要', en: 'Meeting note summaries' }, text: { zh: '长会记录先画成图，再用 AI 总结出结论、待办与负责人。', en: 'Map long meeting notes first, then let AI summarize decisions, action items and owners.' } },
      { title: { zh: '报告与文档草拟', en: 'Drafting reports and docs' }, text: { zh: '把已有导图一键变成结构化 Markdown 报告，作为周报、方案或文档初稿。', en: 'Turn an existing map into a structured Markdown report as a first draft for updates or proposals.' } },
      { title: { zh: '零散想法结构化', en: 'Structuring raw ideas' }, text: { zh: '把随手记录的文字粘进去，立刻得到一张可继续编辑的思维导图。', en: 'Paste raw notes and immediately get an editable mind map to refine.' } }
    ],
    advantages: [
      { title: { zh: '节省整理时间', en: 'Save organizing time' }, text: { zh: '从杂乱文字到清晰结构只需一步，把时间留给思考和决策。', en: 'Go from messy text to clear structure in one step and spend your time on thinking and decisions.' } },
      { title: { zh: '不破坏原图', en: 'Non-destructive reports' }, text: { zh: '总结与报告只读生成，不覆盖你的内容；改图可撤销，随时回退。', en: 'Summaries and reports are read-only and never overwrite your work; edits can be undone at any time.' } },
      { title: { zh: '可配置、可关闭', en: 'Configurable and optional' }, text: { zh: 'AI 由服务端配置模型提供，未配置或调用失败时会回退到本地规则，基础功能不受影响。', en: 'AI is configured server-side; when unconfigured or unavailable it falls back to local rules so core features keep working.' } }
    ]
  },
  {
    slug: 'ai-evolution',
    icon: '🚀',
    title: { zh: 'AI 能力持续进化', en: 'AI that keeps getting better' },
    summary: {
      zh: '总结、报告、文字生成导图、一句话改图都已支持；我们持续打磨模型、提示词与结构化输出，让结果更准确、更贴近你的表达。',
      en: 'Summaries, reports, text-to-map and one-sentence editing are all available; we keep refining models, prompts and structured output so results get more accurate and closer to how you think.'
    },
    intro: {
      zh: 'AI 功能不是一次性的噱头，而是持续迭代的能力。Nous Canvas 会不断优化提示词与结果校验逻辑，并支持接入不同的模型服务：既可以走 OpenAI 兼容接口（含 Ollama、vLLM 等自托管方案），也可以使用 Anthropic Messages API。你可以按团队对质量、速度与数据控制的要求自由选择。',
      en: 'AI is not a one-off gimmick here — it keeps improving. Nous Canvas continuously refines prompts and output validation, and works with different model providers: OpenAI-compatible endpoints (including self-hosted Ollama, vLLM and gateways) as well as the Anthropic Messages API. Choose the balance of quality, speed and data control that fits your team.'
    },
    illustration: ILLUSTRATIONS['ai-evolution'],
    caption: { zh: '持续优化提示词与校验，并支持多种模型服务接入', en: 'Prompts and validation keep improving, with support for multiple model providers' },
    features: [
      { title: { zh: '持续优化的提示词', en: 'Continuously refined prompts' }, text: { zh: '围绕总结、报告、生成导图与改图四类场景反复打磨提示词，结果更稳定。', en: 'Prompts are repeatedly tuned for summarize, report, text-to-map and edit flows to keep results stable.' } },
      { title: { zh: '结构化结果校验', en: 'Validated structured output' }, text: { zh: 'AI 返回的节点操作会先经过结构校验再应用，无效操作不会污染你的导图。', en: 'AI-returned node operations are validated before applying, so invalid actions never corrupt your map.' } },
      { title: { zh: '多种模型服务可选', en: 'Multiple model providers' }, text: { zh: '支持 OpenAI 兼容接口与 Anthropic API；自托管场景可接入 Ollama、vLLM 或代理网关。', en: 'Supports OpenAI-compatible APIs and Anthropic; self-hosted setups can use Ollama, vLLM or a gateway.' } },
      { title: { zh: '失败自动回退', en: 'Graceful fallback' }, text: { zh: '模型未配置或调用失败时自动回退到本地规则，基础整理能力仍然可用。', en: 'If no model is configured or a call fails, the app falls back to local rules so basic organizing still works.' } }
    ],
    scenarios: [
      { title: { zh: '对质量要求高的团队', en: 'Teams that need reliable output' }, text: { zh: '持续迭代的提示词与校验机制，让每次生成的摘要和修改更可预期。', en: 'Iterated prompts and validation make every summary and edit more predictable.' } },
      { title: { zh: '日常高频整理', en: 'Daily high-frequency organizing' }, text: { zh: '把会议、笔记、方案都交给 AI 先整理一遍，人只做最后把关。', en: 'Let AI do a first pass over meetings, notes and proposals while people do the final review.' } },
      { title: { zh: '自托管与数据敏感场景', en: 'Self-hosted and data-sensitive setups' }, text: { zh: '可把模型指向内网 Ollama 或自建网关，数据不出自有环境。', en: 'Point the model at an internal Ollama instance or gateway so data stays inside your environment.' } }
    ],
    advantages: [
      { title: { zh: '越用越准', en: 'Improves over time' }, text: { zh: '模型与提示词持续更新，无需更换工具或重新学习。', en: 'Models and prompts keep improving without switching tools or relearning workflows.' } },
      { title: { zh: '数据可控', en: 'Data stays in your control' }, text: { zh: '可自选服务商与自托管模型，按团队合规要求部署。', en: 'Pick your provider or self-host models to match your compliance requirements.' } },
      { title: { zh: '不绑定单一厂商', en: 'No single-vendor lock-in' }, text: { zh: '通过 OpenAI 兼容协议切换模型只需修改环境配置，成本与质量可灵活权衡。', en: 'Switching models over the OpenAI-compatible protocol is a config change, so you can trade off cost and quality freely.' } }
    ]
  }
];

export function featureBySlug(slug) {
  return FEATURES.find((f) => f.slug === slug) || null;
}

export const FEATURE_SLUGS = FEATURES.map((f) => f.slug);
