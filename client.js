/**
 * Agent memory and knowledge — browser half.
 *
 * One sidebar panel (`agent-memory`) that opens the manager page in the main
 * column. Data comes from the plugin's own same-origin `/api/agent-memory`
 * routes, so the page works in every Web composition instead of depending on a
 * typed Remote binding.
 *
 * Hand-written ModuleLoader bundle: no build step, no dependency beyond the
 * `react` the shell already provides.
 */

window.__ModuleLoader__.load({
  id: 'dsh-agent-vault',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } = React

    /** Sidebar → panel commands: "+" opens the panel's create form. */
    const sidebarBridge = { createAgent: false, onRequestCreateAgent: null }

    const NS = 'agentMemory'

    // ── copy ────────────────────────────────────────────────────────────────
    const DICT = {
      zh: {
        nav: '智能体',
        navRooms: '讨论室',
        title: '智能体',
        subtitle: '每个智能体一段可继承的记忆；知识库由所有智能体共享。',
        agents: '智能体列表',
        create: '新建',
        createTitle: '新建智能体',
        name: '名称',
        namePlaceholder: '例如：重构助手',
        desc: '说明',
        descPlaceholder: '这个智能体负责什么（可选）',
        cancel: '取消',
        confirm: '创建',
        emptyList: '还没有智能体。新建一个开始。',
        emptyPick: '从左侧选择一个智能体，或新建一个。',
        memory: '记忆',
        knowledge: '知识库',
        settings: '设置',
        memoryHint:
          '记忆由智能体在任务完成或交接时写入，只保留下一次必须知道的东西。它不会自动进入会话——是否读入、读入哪一个，由你决定。',
        memoryPlaceholder: '这个智能体上次做到哪里、决定了什么、下一步是什么……',
        chars: '字',
        overLimit: '超出上限，请精简记忆。',
        save: '保存记忆',
        saved: '已保存',
        inherit: '默认智能体',
        inheritHint: '新开的对话没有单独指定智能体时用它；每个对话自己的选择优先。',
        binding: '智能体',
        noAgent: '不指定',
        boundTo: '已绑定 {n} 个对话',
        active: '默认',
        memoryMeta: '记忆更新于',
        never: '尚未写入',
        kbTitle: '共享知识库',
        kbEmpty: '共享知识库还是空的。任何智能体工作时都会往里写，你也可以手动添加。',
        kbHint: '这里由所有智能体共享：谁写进去的经验，其他智能体都能检索到；每条会标出贡献者。',
        shared: '共享',
        contributor: '贡献者',
        allAgents: '全部',
        newEntry: '新建条目',
        searchPlaceholder: '搜索标题、标签、内容…',
        search: '搜索',
        clear: '清空',
        entryTitle: '标题',
        entryTags: '标签（逗号分隔）',
        entryBody: '内容（Markdown）',
        saveEntry: '保存条目',
        deleteEntry: '删除条目',
        back: '返回列表',
        edit: '编辑',
        del: '删除',
        updatedAt: '更新于',
        entryCount: '条',
        noResult: '没有匹配的条目。',
        dirTitle: '知识库目录',
        dirHint:
          '所有智能体共用这一个目录，条目直接放在目录下（不再按智能体分文件夹）。改完立即生效，旧的按智能体分文件夹的内容会自动合并进来。',
        dirPlaceholder: '例如 ~/notes/agent-knowledge',
        dirSave: '保存目录',
        dirsTitle: '目录',
        dirsHint: '在系统文件管理器里打开对应目录；按钮走宿主，页面上不会拿到任意路径。',
        dirMemory: '记忆库目录',
        dirPlugin: '插件目录',
        openDir: '打开',
        openFailed: '打不开这个目录（宿主拒绝了请求）',
        noticeOpened: '已在文件管理器里打开',
        dirDefault: '默认目录',
        dirConfigured: '自定义目录',
        vaultMeta: '记忆 {m}/{limit} 字 · 贡献 {k} 条 · 用于 {u} 个对话',
        deleteVault: '删除智能体',
        deleteVaultHint: '只删除这个智能体的记忆；共享知识库里它贡献的条目会保留。',
        deleteVaultConfirm: '删除智能体「{name}」？',
        confirmDelete: '确认删除',
        confirmCancel: '取消',
        busy: '处理中…',
        loadFailed: '无法连接插件后端',
        retry: '重试',
        noticeSaved: '已保存',
        danger: '危险操作',
        descLabel: '说明',
        rename: '保存名称',
        usageTitle: '正在使用它的对话',
        usageEmpty: '还没有对话使用它。新建对话时可以在顶部那一行选择。',
        usageUnbind: '解除绑定',
        usageTag: '对话',
        untitled: '未命名对话',
        rooms: '讨论室',
        journal: '日志',
        roomsEmpty: '还没有讨论室。新建一个，再点下面的成员名字把智能体加进来。',
        roomName: '讨论室名称',
        roomNamePlaceholder: '例如：架构评审',
        roomMembers: '成员',
        roomMembersHint: '仅显示已加入成员',
        chooseAgents: '选择智能体',
        noRoomMembers: '暂无成员，点击右侧「选择智能体」添加',
        roomMemberJoin: '加入讨论室',
        roomMemberLeave: '移出讨论室',
        roomEmpty: '还没有发言。',
        roomEmptyHint: '在下方输入第一句；用 @成员 可以把这句话派发到它的对话。',
        roomComposeHint: 'Enter 发送 · Shift+Enter 换行 · @成员 派发',
        roomToday: '今天',
        roomYesterday: '昨天',
        roomSenderAgent: '智能体',
        roomSenderOther: '其他',
        roomLead: '负责人',
        manageMembers: '成员管理',
        manageMembersHint: '勾选成员后点「确认」才会生效；取消、Esc 或点击遮罩会放弃本次改动。',
        manageConfirm: '确认',
        manageCancel: '取消',
        manageFailed: '部分成员未能保存：',
        roomNew: '新建讨论室',
        roomPick: '从左侧选择一个讨论室，或新建一个。',
        roomPlaceholder: '以你的身份说一句…',
        deleteRoom: '删除讨论室',
        send: '发送',
        membersUnit: '人',
        messagesUnit: '条消息',
        journalHint: '私有日志：只属于这个智能体的详细记录（类似日记）。其他智能体看不到，也不会自动注入，它自己决定何时查阅。',
        journalEmpty: '这个智能体还没有写日志。',
        journalReadOnly: '日志是追加式的，已有条目只读；要补充就新建一条。',
        team: '团队',
        labelSep: '：',
        teamHint: '项目 = 1 负责人 + N 成员，成员都是已注册智能体。分配后自动唤起成员会话，汇报自动回到负责人。',
        teamNew: '新建项目',
        teamName: '项目名',
        teamLead: '负责人',
        teamMembers: '成员',
        teamCapacity: '并发上限',
        teamCreate: '创建',
        teamCancel: '取消',
        teamEmpty: '还没有团队项目。',
        teamTasks: '任务',
        teamNewTask: '新建任务',
        teamTitle: '标题',
        teamBrief: '任务说明',
        teamAcceptance: '验收标准',
        teamAssignee: '执行人',
        teamAssign: '派给',
        teamDone: '验收完成',
        teamCancelTask: '取消任务',
        teamUnassigned: '未分配',
        teamNoTasks: '这个项目还没有任务。',
        teamReport: '汇报',
        teamQuestion: '问题',
        teamFiles: '文件',
        teamRemove: '移除',
        teamAdd: '加入',
        teamUpdated: '更新',
        teamStatusOpen: '待派',
        teamStatusAssigned: '已派',
        teamStatusRunning: '进行中',
        teamStatusWaiting: '待输入',
        teamStatusReview: '待验收',
        teamStatusBlocked: '受阻',
        teamStatusFailed: '失败',
        teamStatusDone: '完成',
        teamStatusCancelled: '已取消',
        teamRoom: '讨论室',
        teamRoomNone: '不绑定',
        teamRoomAuto: '自动创建讨论室',
        teamRoomBind: '创建并绑定讨论室',
        teamProjects: '团队项目',
        teamArchive: '归档',
        teamArchiveConfirm: '归档项目 “{name}”？归档后它的成员可以加入其他团队。',
        teamArchived: '已归档',
        teamNoFreeAgents: '没有可加入的智能体（都已在其他团队）',
        teamSessionsArchiveProject: '归档本项目成员会话',
        teamSessionsArchiveProjectHint: '归档项目全部成员的会话',
        teamSessionsArchiveMember: '归档该成员会话',
        teamSessionsArchiveMemberHint: '只归档这个成员在本项目的会话',
        teamSessionsArchiveConfirm: '归档项目 “{name}” 的成员会话（共 {n} 个成员）？',
        teamSessionsArchived: '已归档 {n} 个会话',
        teamSessionsArchiveFailed: '归档会话失败',
        roomTeam: '团队',
        roomDispatched: '已派发',
        roomDispatchFailed: '未送达',
        sessionsTab: '对话',
        sessionsHint: '这里按智能体收拢它的对话。已绑定的对话会从左侧工作区列表里隐藏，只能从这里或搜索找到；选择工作区会立即切过去。',
        sessionsAgent: '当前智能体',
        sessionsTitle: '它的对话',
        sessionsEmpty: '这个智能体还没有对话。选一个工作区，点「新建对话」开始。',
        sessionsWorkspace: '工作区',
        sessionsNew: '新建对话',
        sessionsOpen: '打开',
        sessionsNoWorkspace: '未分组',
        sessionsGone: '记录已不存在',
        running: '运行中',
        hideBound: '已绑定对话不在工作区显示',
        hideBoundHint: '绑定到智能体的对话从左侧工作区列表里隐藏；在本页签按智能体查找和打开。',
        sidebarAgents: '智能体对话',
        sidebarCollapse: '收起',
        sidebarExpand: '展开',
        sidebarPanel: '打开智能体面板',
        sideArchived: '只读',
        sideRunning: '运行中',
        sideView: '视图选项',
        sideAddAgent: '添加智能体',
        sideSearch: '搜索智能体或对话',
        sideClose: '关闭搜索',
        sideSearchEmpty: '没有匹配的对话',
        sideSort: '排序',
        sideSortRecent: '最近活动',
        sideSortName: '按名称',
        sideShow: '显示',
        sideShowArchived: '显示归档对话',
        sideGroup: '分组',
        sideCollapseAll: '全部收起',
        sideCompactAll: '只显示智能体名',
        sideCompactOff: '显示对话',
        sideCompactTeams: '只显示团队项目名',
        sideCompactTeamsOff: '显示成员与对话',
        sideExpandAll: '全部展开',
        archiveWeak: '归档',
        archiveStrong: '强归档',
        archiveCancel: '取消归档',
        archiveToStrong: '转为强归档',
        archiveToWeak: '转回归档',
        archiveDo: '归档',
        archiveWeakHint: '已归档：可以查看历史，但发送会被拒绝；可以取消归档或转为强归档。',
        archiveStrongHint: '强归档：彻底隐藏，侧栏不显示、列表灰色、不能打开；可以转回普通归档。',
        archiveBanner: '该对话已归档（只读）：发送会被拒绝',
        archiveDoHint: '归档为只读，可以随时取消。',
        ctxOpen: '打开',
        ctxArchive: '归档',
        ctxArchiveHint: '只读：可读历史，发送被拒绝',
        ctxToStrong: '转化为强归档',
        ctxToStrongHint: '从侧栏隐藏，面板灰显',
        ctxUnarchive: '取消归档',
        ctxUnarchiveHint: '恢复为普通对话',
        ctxNewSession: '在智能体名下创建新对话',
        ctxNewSessionHint: '新建并自动绑定这个智能体',
        ctxCollapse: '收起该智能体',
        ctxExpand: '展开该智能体',
        ctxSelected: '已选',
        ctxUnit: '个对话',
        ctxDoneArchive: '已归档',
        ctxDoneStrong: '已强归档',
        ctxDoneUnarchive: '已取消归档',
        ctxDoneNew: '已新建对话并绑定',
        ctxFailed: '操作失败',
        ctxTip: '右键对话可归档、强归档、取消归档或新建对话；Ctrl / Shift 点击可多选',
        recall: '回忆',
        recallAgentHint: '回忆属于智能体：切换这里就换一个库',
        recallHint: '在当前智能体的日志、记忆审计和共享知识库里按词检索。只查索引，不进提示词，不额外消耗 token。',
        recallPlaceholder: '找什么？一句话或几个关键词',
        recallSearch: '检索',
        recallClear: '清空',
        recallEmpty: '还没检索。先写几个关键词。',
        recallNoResult: '没有命中。换个说法，或放宽来源与日期。',
        recallUnit: '条命中',
        recallAll: '全部来源',
        recallSince: '起始日期',
        recallExpandSoon: '带「关联·」徽标的结果是沿引用、共享实体或同一会话扩出来的一跳邻居；展开项里写着它关联自什么。',
        recallHit: '命中消息',
        recallRoleUser: '用户',
        recallRoleAssistant: '助手',
        recallCopy: '复制该条',
        recallCopied: '已复制到剪贴板',
        recallCopyFail: '复制失败：浏览器拒绝了剪贴板写入',
        recallAliases: '关联别名',
        recallAliasesHint: '查询里出现键名时，把目标词一起检索',
        recallAliasEmpty: '还没有别名',
        recallAliasKey: '说法（如 小鲸鱼）',
        recallAliasTargets: '目标词，逗号分隔',
        recallAliasSave: '保存别名',
        recallAliasSaved: '别名已保存',
        recallAliasDelete: '删除',
        recallIndex: '索引状态',
        recallIndexTotal: '条目',
        recallBuilt: '构建于',
        recallRebuild: '重建索引',
        recallRebuilt: '索引已重建',
        recallSrcJournal: '日志',
        recallSrcLog: '记忆',
        recallSrcKnowledge: '知识库',
        transcripts: '对话入索引',
        transcriptsHint: '允许读取本智能体交接过/绑定过的会话文本（源数据开关）。混合检索默认不包含会话原文，需另开「会话原文进入混合检索」；工具输出与推理过程不入库，密钥会被打码。改动需重启宿主才彻底生效。',
        sleepTitle: '自动压缩与持续折叠（总开关）',
        sleepHint: '开启后，在回合结束或会话空闲检查时，按下方条件尝试压缩；不会改动正在生成的会话。总开关不等于开启持续压缩：还需设置大于 0 的持续压缩目标，或打开「每轮都折叠」。两者都未启用时，只在达到应急阈值后尝试。归档折叠会把旧内容移出工作上下文，保留摘要或指针，后续细节需通过召回读取。',
        sleepThreshold: '应急压缩触发阈值（tokens）',
        sleepThresholdHint: '整个上下文的 token 数达到此值时，即使没有开启持续压缩，也会尝试应急压缩。它不是持续压缩的启动线；例如阈值 325000、目标为 0、每轮折叠关闭时，21 万 token 不会触发。应按模型窗口留出余量，持续压缩目标通常设得比此值低。',
        sleepStats: '已尝试 / 累计折叠',
        sleepFailing: '压缩连续失败',
        sleepEveryTurn: '每轮都折叠',
        sleepEveryTurnHint: '更激进的模式：不必超过持续目标或应急阈值，每轮结束后都会尝试折叠可归档的旧内容，也会在空闲检查时尝试。持续目标填 0 时，没有 token 停止线，但仍受每次最多分片数、最近内容保留和最少收益等限制；填正数也不代表低于该值就完全不折叠。此模式不保证每轮都能折叠，跨轮细节更依赖召回。',
        sleepChunk: '每片折叠大小（tokens）',
        sleepChunkHint: '普通持续折叠时，选择旧内容分片的目标大小，不是折叠后上下文的大小，也不等于实际节省量。达到应急阈值时，会按超出目标的量选择更大的片，以此值为下限，并受应急分片上限限制。',
        sleepKeepUnder: '持续压缩目标（tokens，0 的含义见下方）',
        sleepKeepUnderHint: '关闭「每轮都折叠」时：填正数表示上下文超过此值就尝试持续折叠；填 0 则关闭此触发方式，只保留应急阈值。开启「每轮都折叠」时：填 0 表示没有 token 停止线，而不是关闭折叠。建议先关闭每轮折叠，设置 100000 或 150000；正数至少填 20000。目标不是硬上限，分片数、最近内容保留、冷却和收益门槛可能使一次检查后仍高于目标。',
        sleepProbe: '立即检查并尝试压缩',
        sleepProbeDone: '已尝试 / 未尝试：',
        sleepProbeHint: '不是只读诊断：立即检查所有活跃会话，满足条件时会真正执行压缩或归档。仍遵守总开关、忙碌状态、触发条件和冷却等限制；不会强制折叠。结果显示尝试与未尝试的会话数，不代表全部成功；详细结果写入 index/compaction.jsonl。',
        sleepMinSaved: '单片最低预计节省量（tokens）',
        sleepMinSavedHint: '按模型实际可见内容估算这一片能省多少 token，低于门槛就跳过。原始归档大小不等于实际收益：工具输出可能已被裁剪。折叠也可能降低提示缓存复用，因此不宜为很小的收益频繁折叠；填 0 仅取消收益门槛，不会取消其他限制。',
        recallSrcSession: '对话',
        recallSessions: '对话来源',
        recallSessionsHint: '以下是本智能体有权读取的会话。取消勾选后，该会话不再进入索引（检索不到），但「回到对话」仍可用。',
        recallGoSession: '回到对话',
        recallOpen: '展开全文',
        recallClose: '收起',
        recallScore: '得分',
        recallViaAlias: '关联·别名',
        recallViaRef: '关联·引用',
        recallViaEntity: '关联·实体',
        recallViaSession: '关联·会话',
        recallWhy: '关联自',
        recallSemantic: '语义索引',
        recallSemanticReady: '已就绪',
        recallSemanticMissing: '不可用',
        recallSemanticCount: '条向量',
        recallSemanticNone: '未建立',
        recallSemanticHint: '本地模型未加载',
        recallRuntimeMissing: '缺少本地推理运行时 onnxruntime-node（由 npm 依赖提供），先安装依赖再下载模型',
        recallModelDownload: '下载模型',
        recallModelDownloading: '下载中…',
        recallModelProgress: '已处理文件',
        recallSemanticPrepare: '准备向量',
        recallSemanticSync: '同步向量',
        recallSemanticBusy: '处理中…',
        recallSemanticEmpty: '还没有向量，先点「准备向量」',
        recallMode: '排序',
        recallModeHybrid: '混合',
        recallModeLexical: '仅关键词',
        recallModeFallback: '词法优先',
        recallModeHint: '混合 = 关键词 + 本地向量（日志层），语义相似度低于阈值的候选会被丢弃。词法优先 = 关键词有结果就不再调用向量，只在关键词一条都找不出时才用语义。',
        recallModeSaved: '排序模式已保存',
        recallSessionOriginals: '会话原文进入混合检索',
        recallSessionOriginalsHint: '默认关闭：混合检索只搜笔记、记忆日志与知识库，旧项目的会话原文不会混进当前上下文。打开后只加入「本人 + 同一工作区」的会话，仍不做向量化（旧的 index/sessions 向量不读取）；定向读取用 source: session。',
        recallTuning: '排序微调',
        recallTuningSave: '保存',
        recallHeat: '热度加权',
        recallDedupe: '去重阈值',
        recallMmr: '多样性',
        recallTuningHint: '热度 = 被引用/被打开越多，同分时越靠前（0–0.5，0 关闭）；去重与多样性默认 0，实测语料里没有重复条目可去。',
      },
      en: {
        nav: 'Agents',
        navRooms: 'Rooms',
        title: 'Agents',
        subtitle: 'One inheritable memory per agent; one knowledge base shared by all of them.',
        agents: 'Agents',
        create: 'New',
        createTitle: 'New agent',
        name: 'Name',
        namePlaceholder: 'e.g. Refactor assistant',
        desc: 'Description',
        descPlaceholder: 'What this agent is for (optional)',
        cancel: 'Cancel',
        confirm: 'Create',
        emptyList: 'No agents yet. Create one to start.',
        emptyPick: 'Pick an agent on the left, or create one.',
        memory: 'Memory',
        knowledge: 'Knowledge',
        settings: 'Settings',
        memoryHint:
          'The agent writes this when a task ends or work is handed off. It keeps only what the next run must know. It never enters a session by itself — you choose whether to load it, and which one.',
        memoryPlaceholder: 'Where the agent got to, what it decided, what comes next…',
        chars: 'chars',
        overLimit: 'Over the limit — trim the memory.',
        save: 'Save memory',
        saved: 'Saved',
        inherit: 'Default agent',
        inheritHint: 'Used by a new conversation that has not picked an agent itself; a per-conversation choice wins.',
        binding: 'Agent',
        noAgent: 'None',
        boundTo: 'bound to {n} conversations',
        active: 'Default',
        memoryMeta: 'Memory updated',
        never: 'never written',
        kbTitle: 'Shared knowledge base',
        kbEmpty: 'The shared library is empty. Every agent writes here as it works; you can add entries too.',
        kbHint: 'Shared by every agent: anything one agent records is searchable by the others, and each entry names its contributor.',
        shared: 'shared',
        contributor: 'by',
        allAgents: 'All',
        newEntry: 'New entry',
        searchPlaceholder: 'Search title, tags, content…',
        search: 'Search',
        clear: 'Clear',
        entryTitle: 'Title',
        entryTags: 'Tags (comma separated)',
        entryBody: 'Content (Markdown)',
        saveEntry: 'Save entry',
        deleteEntry: 'Delete entry',
        back: 'Back to list',
        edit: 'Edit',
        del: 'Delete',
        updatedAt: 'updated',
        entryCount: 'entries',
        noResult: 'No matching entries.',
        dirTitle: 'Knowledge directory',
        dirHint:
          'Every agent shares this one directory; entries sit directly in it instead of per-agent folders. Changes apply immediately, and any older per-agent folders are folded in automatically.',
        dirPlaceholder: 'e.g. ~/notes/agent-knowledge',
        dirSave: 'Save directory',
        dirsTitle: 'Folders',
        dirsHint: 'Open them in the system file manager. The button goes through the host, so the page never sees a free-form path.',
        dirMemory: 'Memory folder',
        dirPlugin: 'Plugin folder',
        openDir: 'Open',
        openFailed: 'Could not open that folder (the host refused)',
        noticeOpened: 'Opened in the file manager',
        dirDefault: 'Default directory',
        dirConfigured: 'Custom directory',
        vaultMeta: 'memory {m}/{limit} · contributed {k} · used by {u}',
        deleteVault: 'Delete agent',
        deleteVaultHint: 'Removes this agent’s memory only; entries it contributed stay in the shared library.',
        deleteVaultConfirm: 'Delete agent “{name}”?',
        confirmDelete: 'Delete',
        confirmCancel: 'Cancel',
        busy: 'Working…',
        loadFailed: 'Cannot reach the plugin backend',
        retry: 'Retry',
        noticeSaved: 'Saved',
        danger: 'Danger zone',
        descLabel: 'Description',
        rename: 'Save name',
        usageTitle: 'Conversations using it',
        usageEmpty: 'No conversation uses it yet. Pick one in the New Session row.',
        usageUnbind: 'Unbind',
        usageTag: 'session',
        untitled: 'Untitled conversation',
        rooms: 'Rooms',
        journal: 'Journal',
        roomsEmpty: 'No rooms yet. Create one, then click member names to add agents.',
        roomName: 'Room name',
        roomNamePlaceholder: 'e.g. Architecture review',
        roomMembers: 'Members',
        roomMembersHint: 'Only joined members are shown',
        chooseAgents: 'Choose agents',
        noRoomMembers: 'No members yet. Use "Choose agents" to add some.',
        roomMemberJoin: 'Join the room',
        roomMemberLeave: 'Remove from the room',
        roomEmpty: 'No messages yet.',
        roomEmptyHint: 'Write the first message below; mention @agent to dispatch it to that agent’s conversation.',
        roomComposeHint: 'Enter sends · Shift+Enter for a new line · @member dispatches',
        roomToday: 'Today',
        roomYesterday: 'Yesterday',
        roomSenderAgent: 'agent',
        roomSenderOther: 'other',
        roomLead: 'Lead',
        manageMembers: 'Manage members',
        manageMembersHint: 'Changes apply only after Confirm; Cancel, Escape or the backdrop discards them.',
        manageConfirm: 'Confirm',
        manageCancel: 'Cancel',
        manageFailed: 'Some changes could not be saved:',
        roomNew: 'New room',
        roomPick: 'Pick a room on the left, or create one.',
        roomPlaceholder: 'Say something as yourself…',
        deleteRoom: 'Delete room',
        send: 'Send',
        membersUnit: 'members',
        messagesUnit: 'messages',
        journalHint: 'Private journal: the detailed diary-like record of this one agent. Other agents cannot see it, nothing is injected automatically, and the agent decides when to consult it.',
        journalEmpty: 'This agent has not written a journal entry yet.',
        journalReadOnly: 'The journal is append-only, so an existing entry is read-only; add a new one instead.',
        team: 'Teams',
        labelSep: ': ',
        teamHint: 'A project is one lead and several members, all registered agents. Assigning a task wakes the member, and reports come back to the lead.',
        teamNew: 'New project',
        teamName: 'Project name',
        teamLead: 'Lead',
        teamMembers: 'Members',
        teamCapacity: 'Concurrency',
        teamCreate: 'Create',
        teamCancel: 'Cancel',
        teamEmpty: 'No team projects yet.',
        teamTasks: 'Tasks',
        teamNewTask: 'New task',
        teamTitle: 'Title',
        teamBrief: 'Brief',
        teamAcceptance: 'Acceptance',
        teamAssignee: 'Assignee',
        teamAssign: 'Assign to',
        teamDone: 'Accept',
        teamCancelTask: 'Cancel task',
        teamUnassigned: 'Unassigned',
        teamNoTasks: 'No tasks in this project yet.',
        teamReport: 'Report',
        teamQuestion: 'Question',
        teamFiles: 'Files',
        teamRemove: 'Remove',
        teamAdd: 'Add',
        teamUpdated: 'updated',
        teamStatusOpen: 'open',
        teamStatusAssigned: 'assigned',
        teamStatusRunning: 'running',
        teamStatusWaiting: 'waiting',
        teamStatusReview: 'review',
        teamStatusBlocked: 'blocked',
        teamStatusFailed: 'failed',
        teamStatusDone: 'done',
        teamStatusCancelled: 'cancelled',
        teamRoom: 'Room',
        teamRoomNone: 'No room',
        teamRoomAuto: 'Create a room automatically',
        teamRoomBind: 'Create and bind a room',
        teamProjects: 'Team projects',
        teamArchive: 'Archive',
        teamArchiveConfirm: 'Archive project "{name}"? Its members become free to join another team.',
        teamArchived: 'archived',
        teamNoFreeAgents: 'No agents left to add — all are in other teams',
        teamSessionsArchiveProject: 'Archive all member sessions',
        teamSessionsArchiveProjectHint: 'Archive every member’s sessions in this project',
        teamSessionsArchiveMember: 'Archive this member’s sessions',
        teamSessionsArchiveMemberHint: 'Only this member’s sessions in this project',
        teamSessionsArchiveConfirm: 'Archive member sessions in "{name}" ({n} members)?',
        teamSessionsArchived: 'Archived {n} sessions',
        teamSessionsArchiveFailed: 'Could not archive sessions',
        roomTeam: 'Team',
        roomDispatched: 'dispatched',
        roomDispatchFailed: 'not delivered',
        sessionsTab: 'Sessions',
        sessionsHint: 'Each agent keeps its own conversations here. Bound conversations are hidden from the workspace list on the left; find them here or through search. Picking a workspace switches to it right away.',
        sessionsAgent: 'Agent',
        sessionsTitle: 'Its conversations',
        sessionsEmpty: 'This agent has no conversation yet. Pick a workspace and press New conversation.',
        sessionsWorkspace: 'Workspace',
        sessionsNew: 'New conversation',
        sessionsOpen: 'Open',
        sessionsNoWorkspace: 'unassigned',
        sessionsGone: 'log missing',
        running: 'running',
        hideBound: 'Hide bound conversations from workspaces',
        hideBoundHint: 'Conversations bound to an agent are hidden in the workspace list and found here, per agent.',
        sidebarAgents: 'Agent conversations',
        sidebarCollapse: 'Collapse',
        sidebarExpand: 'Expand',
        sidebarPanel: 'Open the Agents panel',
        sideArchived: 'read-only',
        sideRunning: 'running',
        sideView: 'View options',
        sideAddAgent: 'Add agent',
        sideSearch: 'Search agents or conversations',
        sideClose: 'Close search',
        sideSearchEmpty: 'No matching conversations',
        sideSort: 'Sort',
        sideSortRecent: 'Recent activity',
        sideSortName: 'Name',
        sideShow: 'Show',
        sideShowArchived: 'Archived conversations',
        sideGroup: 'Groups',
        sideCollapseAll: 'Collapse all',
        sideCompactAll: 'Agents only',
        sideCompactOff: 'Show conversations',
        sideCompactTeams: 'Project names only',
        sideCompactTeamsOff: 'Show members and conversations',
        sideExpandAll: 'Expand all',
        archiveWeak: 'archived',
        archiveStrong: 'strong archive',
        archiveCancel: 'Cancel archive',
        archiveToStrong: 'Make strong',
        archiveToWeak: 'Back to archived',
        archiveDo: 'Archive',
        archiveWeakHint: 'Archived: history stays readable, but sending is rejected. Cancel it or promote it to strong.',
        archiveStrongHint: 'Strong archive: fully hidden — grey here, absent from the sidebar, cannot open. Can be turned back to a normal archive.',
        archiveBanner: 'This conversation is archived (read-only): sending is blocked',
        archiveDoHint: 'Archive as read-only; you can cancel later.',
        ctxOpen: 'Open',
        ctxArchive: 'Archive',
        ctxArchiveHint: 'Read-only: history readable, sending rejected',
        ctxToStrong: 'Make strong archive',
        ctxToStrongHint: 'Hidden from the sidebar, greyed in the panel',
        ctxUnarchive: 'Cancel archive',
        ctxUnarchiveHint: 'Back to a normal conversation',
        ctxNewSession: 'New conversation under this agent',
        ctxNewSessionHint: 'Creates and binds it to this agent',
        ctxCollapse: 'Collapse this agent',
        ctxExpand: 'Expand this agent',
        ctxSelected: 'Selected',
        ctxUnit: 'conversations',
        ctxDoneArchive: 'Archived',
        ctxDoneStrong: 'Strong-archived',
        ctxDoneUnarchive: 'Archive cancelled',
        ctxDoneNew: 'New conversation created and bound',
        ctxFailed: 'Action failed',
        ctxTip: 'Right-click a conversation to archive, strong-archive, cancel the archive, or start a new one; Ctrl / Shift click multi-selects',
        recall: 'Recall',
        recallAgentHint: 'Recall is per agent: switching here switches the store',
        recallHint: 'Keyword search over this agent’s journal, its memory audit log and the shared knowledge base. Index-only: it never enters the prompt and costs no tokens.',
        recallPlaceholder: 'What are you looking for?',
        recallSearch: 'Search',
        recallClear: 'Clear',
        recallEmpty: 'Nothing searched yet. Type a few keywords.',
        recallNoResult: 'No hits. Try another wording, or loosen the source and date filters.',
        recallUnit: 'hits',
        recallAll: 'All sources',
        recallSince: 'Since',
        recallExpandSoon: 'A "related·" badge marks a one-hop neighbour reached through a citation, a shared entity, or the same session; the expanded row says what it is related via.',
        recallHit: 'hit message',
        recallRoleUser: 'user',
        recallRoleAssistant: 'assistant',
        recallCopy: 'Copy this message',
        recallCopied: 'Copied to the clipboard',
        recallCopyFail: 'Copy failed: the browser refused clipboard access',
        recallAliases: 'Aliases',
        recallAliasesHint: 'when a query contains the key, its targets are searched as well',
        recallAliasEmpty: 'No aliases yet',
        recallAliasKey: 'phrase (e.g. 小鲸鱼)',
        recallAliasTargets: 'target words, comma separated',
        recallAliasSave: 'Save alias',
        recallAliasSaved: 'Alias saved',
        recallAliasDelete: 'Delete',
        recallIndex: 'Index status',
        recallIndexTotal: 'entries',
        recallBuilt: 'built',
        recallRebuild: 'Rebuild index',
        recallRebuilt: 'Index rebuilt',
        recallSrcJournal: 'journal',
        recallSrcLog: 'memory',
        recallSrcKnowledge: 'knowledge',
        transcripts: 'Index conversations',
        transcriptsHint: 'Allow reading the text of sessions this agent handed off or is bound to (source switch). Mixed recall does NOT include conversation originals unless the separate session switch is on; tool results and reasoning stay out, secrets are masked. Changes need a host restart to fully apply.',
        sleepTitle: 'Automatic compaction and continuous folding (master switch)',
        sleepHint: 'When enabled, checks at turn end or while idle attempt compaction under the conditions below; sessions that are generating are left alone. This switch alone does not enable continuous folding: set a positive context target or enable Fold every turn. With neither, only the emergency threshold triggers an attempt. Archive folding moves old material out of the working context and leaves a summary or pointer; use recall for details later.',
        sleepThreshold: 'Emergency compaction threshold (tokens)',
        sleepThresholdHint: 'Attempts emergency compaction when the whole context reaches this size, even without continuous folding. This is separate from the continuous target: with a 325000 threshold, target 0 and Fold every turn off, 210000 tokens will not trigger a fold. Leave room within the model window; normally set the continuous target below this threshold.',
        sleepStats: 'attempts / folded',
        sleepFailing: 'Compaction failing repeatedly',
        sleepEveryTurn: 'Fold every turn',
        sleepEveryTurnHint: 'More aggressive: attempts to fold eligible old material after each turn and during idle checks, without needing to exceed either target or threshold. Target 0 removes the token stopping line, but slice limits, recent-content retention and minimum savings still apply. A positive target does not prevent all folding below it in this mode. An attempt may still skip; cross-turn details rely more on recall.',
        sleepChunk: 'Target size per slice (tokens)',
        sleepChunkHint: 'The target amount of old material selected for a normal continuous fold, not the resulting context size or actual saving. At the emergency threshold, larger slices are selected based on the excess over the target, using this size as a floor and the emergency slice limit as a cap.',
        sleepKeepUnder: 'Continuous context target (tokens; see below for 0)',
        sleepKeepUnderHint: 'With Fold every turn OFF: a positive value triggers continuous folding above that size; 0 disables this trigger, leaving only the emergency threshold. With Fold every turn ON: 0 means no token stopping line, not folding disabled. Start with every-turn folding off and a target of 100000 or 150000; positive values must be at least 20000. This is not a hard cap: slice limits, recent-content retention, cooldown and minimum savings may leave the context above target after a check.',
        sleepProbe: 'Check and attempt compaction now',
        sleepProbeDone: 'attempted / not attempted:',
        sleepProbeHint: 'Not read-only: checks all live sessions now and actually compacts or archives when eligible. Still respects the master switch, busy state, trigger conditions and cooldown; it does not force a fold. Counts show attempted versus unattempted sessions, not successful folds. Details are recorded in index/compaction.jsonl.',
        sleepMinSaved: 'Minimum estimated saving per slice (tokens)',
        sleepMinSavedHint: 'Estimates savings in model-visible tokens and skips slices below this value. Archive size is not actual saving: tool output may already be trimmed. Folding can also reduce prompt-cache reuse, so avoid frequent folds for tiny savings. Setting 0 removes only this savings gate, not the other limits.',
        recallSrcSession: 'conversation',
        recallSessions: 'Conversations',
        recallSessionsHint: 'Sessions this agent may read. Uncheck one to keep it out of the index (it will not be searchable), while "Go to conversation" still works.',
        recallGoSession: 'Go to conversation',
        recallOpen: 'Open',
        recallClose: 'Close',
        recallScore: 'score',
        recallViaAlias: 'related·alias',
        recallViaRef: 'related·citation',
        recallViaEntity: 'related·entity',
        recallViaSession: 'related·session',
        recallWhy: 'related via',
        recallSemantic: 'Semantic index',
        recallSemanticReady: 'ready',
        recallSemanticMissing: 'unavailable',
        recallSemanticCount: 'vectors',
        recallSemanticNone: 'not built',
        recallSemanticHint: 'local model not loaded',
        recallRuntimeMissing: 'The native runtime onnxruntime-node is missing (it comes from the npm dependency); install dependencies before downloading the model.',
        recallModelDownload: 'Download model',
        recallModelDownloading: 'Downloading…',
        recallModelProgress: 'files processed',
        recallSemanticPrepare: 'Prepare vectors',
        recallSemanticSync: 'Sync vectors',
        recallSemanticBusy: 'working…',
        recallSemanticEmpty: 'No vectors yet — click "Prepare vectors"',
        recallMode: 'Ranking',
        recallModeHybrid: 'Hybrid',
        recallModeLexical: 'Keywords only',
        recallModeFallback: 'Lexical first',
        recallModeHint: 'Hybrid = keywords + local vectors over the journal layer; candidates below the cosine floor are dropped. Lexical first = keywords when they match, vectors only when they match nothing.',
        recallModeSaved: 'Ranking mode saved',
        recallSessionOriginals: 'Mix conversation originals into recall',
        recallSessionOriginalsHint: 'Off by default: mixed search covers notes, the memory log and the knowledge base, so an older project\'s transcript cannot leak into the current context. When on, only the agent\'s own sessions in the same workspace are added, and they are never embedded (old index/sessions vectors are ignored). Use source: session for an explicit read.',
        recallTuning: 'Rank tuning',
        recallTuningSave: 'Save',
        recallHeat: 'Heat',
        recallDedupe: 'Dedupe',
        recallMmr: 'Diversity',
        recallTuningHint: 'Heat = cited/opened entries win ties (0–0.5, 0 disables); dedupe and diversity default to 0 — the real corpus had nothing to dedupe.',
      },
    }

    const CSS = `
.am-root{position:relative;height:100%;min-height:0;display:flex;align-items:stretch;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary);overflow:hidden}
.am-side{width:264px;flex:none;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 40%,transparent)}
.am-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:16px 14px 10px}
.am-side-title{font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}
.am-vaults{flex:1;min-height:0;overflow-y:auto;padding:0 8px 8px;display:flex;flex-direction:column;gap:2px}
.am-vault{display:flex;flex-direction:column;gap:2px;align-items:flex-start;width:100%;text-align:left;padding:9px 10px;border-radius:10px;border:1px solid transparent;background:transparent;color:inherit;font:inherit;cursor:pointer;transition:background .14s ease,border-color .14s ease}
.am-vault:hover{background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 88%,transparent);border-color:var(--dsw-alias-border-l1)}
.am-vault.is-active{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent)}
.am-vault-row{display:flex;align-items:center;gap:6px;width:100%}
.am-vault-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.am-vault-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.am-room-new{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;margin-top:6px;padding:9px 10px;border-radius:10px;border:1px dashed color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,var(--dsw-alias-border-l1));background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:600;cursor:pointer;transition:border-color .14s ease,background .14s ease,color .14s ease}
.am-room-new:hover{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,transparent);color:var(--dsw-alias-label-primary)}
.am-badge{flex:none;font-size:10px;font-weight:650;padding:1px 7px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-side-foot{padding:10px 14px 14px;border-top:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:4px}
.am-side-label{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.am-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;word-break:break-all;color:var(--dsw-alias-label-secondary);line-height:1.45}
.am-dir-row{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.am-dir-row:first-of-type{border-top:0;padding-top:2px}
.am-dir-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.am-dir-name{font-size:12px;color:var(--dsw-alias-label-primary)}
.am-dir-row .am-path{word-break:break-all}
.am-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.am-head{display:flex;align-items:flex-start;gap:16px;padding:20px 26px 14px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.am-head-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.am-head-name{margin:0;font-size:17px;font-weight:700;letter-spacing:-.2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-head-sub{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.am-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-switch{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none;padding:5px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent)}
.am-switch input{appearance:none;width:26px;height:15px;border-radius:999px;background:var(--dsw-alias-border-l2);position:relative;cursor:pointer;transition:background .16s ease;flex:none;margin:0}
.am-switch input::after{content:"";position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:var(--dsw-alias-label-on-accent,#fff);transition:transform .16s ease}
.am-switch input:checked{background:var(--dsw-alias-state-success-primary)}
.am-switch input:checked::after{transform:translateX(11px)}
.am-tabs{display:flex;gap:4px;padding:10px 26px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.am-tab{padding:7px 12px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-weight:600;cursor:pointer}
.am-tab.is-active{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-state-business-primary)}
.am-body{flex:1;min-height:0;overflow-y:auto;padding:18px 26px 26px;display:flex;flex-direction:column;gap:12px}
.am-note{margin:0;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary)}
.am-note-dim{margin:0;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.am-textarea{width:100%;box-sizing:border-box;min-height:210px;resize:vertical;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent);color:inherit;font:inherit;line-height:1.7;outline:none}
.am-textarea-sm{min-height:78px}
.am-textarea:focus,.am-input:focus{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,var(--dsw-alias-border-l1))}
.am-textarea.is-over{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,var(--dsw-alias-state-business-primary)) 60%,var(--dsw-alias-border-l1))}
.am-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-row-end{justify-content:flex-end}
.am-counter{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.am-counter.is-over{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-state-business-primary))}
.am-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent);color:var(--dsw-alias-label-secondary);font:inherit;font-weight:600;cursor:pointer;transition:border-color .14s ease,color .14s ease,background .14s ease}
.am-btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-primary)}
.am-btn:disabled{opacity:.5;cursor:default}
.am-btn-primary{border-color:transparent;background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-accent,#fff)}
.am-btn-primary:hover:not(:disabled){color:var(--dsw-alias-label-on-accent,#fff);filter:brightness(1.05)}
.am-btn-ghost{border-color:transparent;background:transparent}
.am-btn-danger{border-color:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 45%,transparent);color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary));background:transparent}
.am-btn-sm{padding:4px 10px;font-size:12px;border-radius:8px}
.am-input{width:100%;box-sizing:border-box;padding:8px 11px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent);color:inherit;font:inherit;outline:none}
.am-input-sm{width:72px;flex:0 0 auto;padding:5px 8px;font-size:12px}
.am-field{display:flex;flex-direction:column;gap:5px}
.am-label{font-size:11px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}
.am-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:40px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}
.am-list{display:flex;flex-direction:column;gap:6px}
.am-recall-hit{display:flex;flex-direction:column;gap:6px}
.am-item-hit{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-text-secondary);opacity:.85;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.am-alias-list{display:flex;flex-direction:column;gap:6px}.am-alias-row{display:flex;align-items:center;gap:8px;font-size:12px}.am-alias-key{font-weight:600}.am-alias-targets{flex:1;color:var(--dsw-alias-text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-recall-detail{white-space:pre-wrap;padding:10px 12px;border-radius:10px;border:1px dashed var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 30%,transparent);font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);max-height:320px;overflow:auto}
.am-item{display:flex;flex-direction:column;gap:3px;width:100%;text-align:left;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 45%,transparent);color:inherit;font:inherit;cursor:pointer}
.am-item:hover{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,var(--dsw-alias-border-l1))}
.am-item-title{font-weight:650;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-item-snippet{font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.am-item-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;gap:10px;flex-wrap:wrap}
.am-tag{font-size:10.5px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary)}
.am-team-tag{flex:none;max-width:88px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary)}
.am-project-heading{margin:10px 10px 4px}
.am-project{margin:0 2px}
.am-project-head{display:flex;align-items:center;gap:6px;width:100%;height:30px;padding:0 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13px;line-height:20px;cursor:pointer;text-align:left}
.am-project-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-project-caret{width:12px;flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px}
.am-project-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-meta{flex:none;font-size:10px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.am-project-room{display:block;width:calc(100% - 24px);margin:0 0 3px 24px;padding:0;border:0;background:none;font-family:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-room:hover{color:var(--dsw-alias-label-secondary)}
.am-project-member{padding-left:6px}
.am-project-member .am-side-agent-row{height:30px;padding:0 8px;font-size:13px}
.am-star{width:14px;flex:none;color:var(--dsw-alias-state-business-primary);font-size:11px;line-height:20px;text-align:center}
.am-project-role{margin-left:auto;flex:none;font-size:10px;color:var(--dsw-alias-label-tertiary)}
.am-project-session{display:flex;align-items:center;gap:6px;width:calc(100% - 24px);margin:0 0 1px 24px;padding:2px 6px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;font-family:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer;text-align:left}
.am-project-session:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.am-project-session-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-session-dot{width:6px;height:6px;flex:none;border-radius:999px;background:var(--dsw-alias-state-success-primary)}

.am-error{margin:0;padding:10px 12px;border-radius:10px;font-size:12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 45%,transparent);color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary));background:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 8%,transparent)}
.am-toast{font-size:12px;color:var(--dsw-alias-state-success-primary)}
.am-divider{height:1px;background:var(--dsw-alias-border-l1);margin:4px 0}
.am-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.am-usage-title{font-weight:600;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The sidebar's scroll region is a 4px / 1fr / padding grid in DSH 0.2.2+, so an
   auto-placed child lands in the 4px rail column (measured: width 4px). Pin it to
   the content column; harmless where the parent is not a grid. */
.am-side-agents{grid-column:2;min-width:0;flex:none;display:flex;flex-direction:column;padding:2px 0;margin:6px 0 8px}
/* The shell rearranged its sidebar grid in 0.2.2: keep the section visible
   even when the new parent is a grid row with a fixed track. */
#am-sidebar-agents{display:flex!important;visibility:visible!important;opacity:1!important;height:auto!important;max-height:none!important;min-height:38px!important;overflow:visible!important}
#am-side-teams{display:flex!important;visibility:visible!important;opacity:1!important;height:auto!important;max-height:none!important;min-height:38px!important;overflow:visible!important}
.am-side-teams{margin-bottom:2px}
#am-side-teams[hidden]{display:none!important}
.am-side-agents.is-collapsed .am-side-agents-list,.am-side-agents.is-collapsed .am-side-view{display:none}
.am-side-agents-head{box-sizing:border-box;display:flex;align-items:center;gap:6px;height:38px;margin:0 0 6px;padding-left:6px;color:var(--dsw-alias-label-tertiary);overflow:hidden}
.am-side-agents-title{font-family:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);background:none;border:0;padding:0;cursor:pointer;white-space:nowrap}
.am-side-agents-title:hover{color:var(--dsw-alias-label-secondary)}
.am-side-agents-count{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.am-side-agents-actions{margin-left:auto;display:flex;align-items:center;gap:4px;flex:none}
.am-side-compact-btn.is-on{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-l2)}
.am-side-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;flex:none;font-family:inherit;font-size:13px;line-height:1}
.am-side-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-side-agents-toggle svg{transition:transform .15s var(--ds-ease-in-out)}
.am-side-agents-toggle.is-open svg{transform:rotate(90deg)}
.am-side-search{display:none;flex:1;min-width:0;align-items:center;gap:2px}
.am-side-agents-head.is-searching .am-side-agents-title,.am-side-agents-head.is-searching .am-side-agents-count,.am-side-agents-head.is-searching .am-side-agents-actions{display:none}
.am-side-agents-head.is-searching .am-side-search{display:flex}
.am-side-search-input{flex:1;min-width:0;height:28px;padding:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:18px}
.am-side-search-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.am-side-agents-list{display:flex;flex-direction:column;gap:2px;max-height:min(52vh,420px);overflow:auto;scrollbar-width:thin}
.am-side-agent{display:flex;flex-direction:column}
.am-side-agent-row{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:20px;cursor:pointer;text-align:left;user-select:none}
.am-side-agent-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-side-agent-chevron{width:14px;height:14px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);transition:transform .15s var(--ds-ease-in-out)}
.am-side-agent-chevron.is-open{transform:rotate(90deg)}
.am-side-agent-slot{width:16px;height:20px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px}
.am-side-agent-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-side-agent-count{flex:none;font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.am-side-projects-head{margin:10px 0 2px;padding:0 10px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.am-project-side{display:flex;flex-direction:column}
.am-project-side-head{display:flex;align-items:center;gap:6px;width:100%;height:32px;padding:0 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:20px;cursor:pointer;text-align:left}
.am-project-side-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-project-side-caret{width:14px;height:14px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);transition:transform .15s var(--ds-ease-in-out)}
.am-project-side-caret.is-open{transform:rotate(90deg)}
.am-project-side-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-side-room{margin:0 10px 2px 34px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-side-member{display:flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 30px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.am-project-side-star{width:14px;flex:none;text-align:center;font-size:11px;color:var(--dsw-alias-state-business-primary)}
.am-project-side-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-project-side-role{margin-left:auto;flex:none;font-size:10px;color:var(--dsw-alias-label-tertiary)}
.am-project-side .am-side-sessions{padding-left:30px}
.am-side-sessions{display:flex;flex-direction:column;gap:2px;padding:2px 0 6px 16px}
.am-side-session{display:flex;align-items:center;gap:8px;width:100%;height:34px;padding:0 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:20px;cursor:pointer;text-align:left;user-select:none}
.am-side-session:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-side-session-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-side-session-meta{flex:none;max-width:45%;font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-side-session-state{flex:none;display:inline-flex;align-items:center;gap:4px}
.am-side-session-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary)}
.am-side-session-tag{font-size:10px;line-height:16px;padding:0 4px;border-radius:4px;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l1)}
.am-side-session.is-weak{opacity:.6}
.am-side-view{display:flex;flex-direction:column;gap:2px;margin:2px 6px 8px;padding:6px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 96%,transparent);box-shadow:0 8px 24px rgba(0,0,0,.18)}
.am-side-view[hidden]{display:none}
.am-side-view-title{padding:8px 10px 3px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.am-side-view-item{display:flex;align-items:center;justify-content:space-between;width:100%;height:30px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:18px;cursor:pointer;text-align:left}
.am-side-view-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-side-view-item.is-active::after{content:'✓';font-size:11px;color:var(--dsw-alias-state-business-primary)}
.am-side-empty{padding:16px 10px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);text-align:center}
.am-card.is-strong{opacity:.5}
.am-archive-banner{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:60;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 94%,transparent);box-shadow:0 6px 24px rgba(0,0,0,.25);font-size:12px;color:var(--dsw-alias-label-secondary)}
.am-view-tabs{display:flex;gap:4px;padding:0 10px 8px}
.am-view-tab{flex:1;padding:5px 8px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.am-view-tab:hover{color:var(--dsw-alias-label-primary)}
.am-view-tab.is-active{border-color:var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 80%,transparent);color:var(--dsw-alias-label-primary)}
.am-room-head{flex-wrap:wrap}
.am-room-stats{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.am-room-stat{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 45%,transparent);font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.am-room-stat.is-team{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-state-business-primary)}
.am-room-members{display:flex;flex-direction:column;align-items:stretch;gap:8px;padding:10px 26px;border-bottom:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 25%,transparent)}
.am-room-members-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;width:100%}
.am-room-members-label{display:flex;flex-direction:column;flex:1;min-width:0;gap:1px;padding-top:3px}
.am-room-members-title{font-size:11px;line-height:16px;font-weight:650;color:var(--dsw-alias-label-secondary)}
.am-room-members-hint{font-size:10px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.am-choose-agents{flex:none}
.am-members-list{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.am-members-empty{padding:2px 0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.am-member{display:inline-flex;align-items:center;gap:6px;padding:3px 10px 3px 4px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;transition:border-color .14s ease,background .14s ease,color .14s ease}
.am-member:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.am-member:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,transparent);outline-offset:1px}
.am-member-avatar{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 14%,transparent);color:var(--dsw-alias-label-secondary);font-size:10px;font-weight:700;line-height:1}
.am-member-name{max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-room-lead{display:inline-flex;align-items:center;flex:none;padding:0 5px;border-radius:4px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary);font-size:9.5px;line-height:14px;font-weight:700;letter-spacing:.02em}
.am-member.is-in{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-member.is-in .am-member-avatar{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-room-flow{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:18px 26px 22px;display:flex;flex-direction:column;gap:14px;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.am-room-flow::-webkit-scrollbar{width:8px}
.am-room-flow::-webkit-scrollbar-track{background:transparent}
.am-room-flow::-webkit-scrollbar-thumb{border-radius:999px;border:2px solid transparent;background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 35%,transparent);background-clip:padding-box}
.am-room-flow::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 55%,transparent);background-clip:padding-box}
.am-room-day{display:flex;align-items:center;gap:10px;flex:none;align-self:stretch;color:var(--dsw-alias-label-tertiary);font-size:10.5px;line-height:16px;letter-spacing:.02em}
.am-room-day::before,.am-room-day::after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l1)}
.am-room-day span{flex:none;padding:1px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent)}
.am-msg{display:flex;align-items:flex-start;gap:9px;max-width:min(720px,88%);align-self:flex-start}
.am-msg.is-self{align-self:flex-end;flex-direction:row-reverse}
.am-msg-avatar{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;margin-top:2px;border-radius:50%;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:700;line-height:1}
.am-msg.is-self .am-msg-avatar{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);color:var(--dsw-alias-state-business-primary)}
.am-msg-body{display:flex;flex-direction:column;gap:4px;min-width:0}
.am-msg.is-self .am-msg-body{align-items:flex-end}
.am-msg-head{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;max-width:100%}
.am-msg.is-self .am-msg-head{justify-content:flex-end}
.am-msg-from{font-size:12px;font-weight:650;color:var(--dsw-alias-label-primary);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-msg-role{flex:none;padding:0 5px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);font-size:9.5px;line-height:14px;font-weight:600}
.am-msg-role.is-agent{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-state-business-primary)}
.am-msg-role.is-other{background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 8%,transparent);color:var(--dsw-alias-label-secondary)}
.am-msg-time{flex:none;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-variant-numeric:tabular-nums}
.am-msg-bubble{max-width:100%;padding:9px 12px;border-radius:4px 12px 12px 12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 62%,transparent);box-shadow:0 1px 2px rgba(0,0,0,.04)}
.am-msg.is-self .am-msg-bubble{border-radius:12px 4px 12px 12px;border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 11%,transparent);box-shadow:none}
.am-msg.is-other .am-msg-bubble{border-style:dashed;background:transparent;box-shadow:none}
.am-msg-text{font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;color:var(--dsw-alias-label-secondary)}
.am-msg.is-self .am-msg-text{color:var(--dsw-alias-label-primary)}
.am-msg-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.am-msg.is-self .am-msg-badges{justify-content:flex-end}
.am-msg-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;border:1px solid;font-size:10px;line-height:16px;font-variant-numeric:tabular-nums}
.am-msg-badge.is-ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-msg-badge.is-fail{border-color:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 9%,transparent);color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary))}
.am-room-empty{flex:1;min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:32px 20px;text-align:center}
.am-room-empty-icon{width:38px;height:38px;color:var(--dsw-alias-label-tertiary);opacity:.75}
.am-room-empty-title{margin:0;font-size:13px;font-weight:650;color:var(--dsw-alias-label-secondary)}
.am-room-empty-hint{margin:0;max-width:320px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.am-room-compose{padding:12px 26px 16px;border-top:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 30%,transparent)}
.am-compose-box{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent);transition:border-color .14s ease,box-shadow .14s ease}
.am-compose-box:focus-within{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,var(--dsw-alias-border-l1));box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent)}
.am-room-input{width:100%;box-sizing:border-box;min-height:54px;max-height:160px;resize:vertical;padding:2px;border:0;border-radius:0;background:transparent;box-shadow:none;outline:none;font-size:13px;line-height:1.65}
.am-room-input:focus{border:0}
.am-compose-bar{display:flex;align-items:center;gap:10px}
.am-compose-hint{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.am-send{flex:none;margin-left:auto;padding:5px 16px;border-radius:999px}
.am-split{display:flex;flex-direction:column;gap:10px;max-width:760px}
.am-card{padding:14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 35%,transparent);display:flex;flex-direction:column;gap:9px}
.am-danger-card{border-color:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-state-business-primary)) 40%,transparent)}
.am-hero{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.am-hero select{font:inherit;font-size:12px;padding:4px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent);color:var(--dsw-alias-label-primary);outline:none;max-width:150px}
.am-hero select:focus{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,var(--dsw-alias-border-l1))}
.am-ctx{position:fixed;z-index:90;display:flex;flex-direction:column;gap:1px;min-width:212px;max-width:min(320px,90vw);padding:4px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 98%,transparent);box-shadow:0 12px 32px rgba(0,0,0,.3);font-family:inherit}
.am-ctx-head{padding:6px 10px 4px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.am-ctx-item{display:flex;flex-direction:column;align-items:flex-start;gap:1px;width:100%;box-sizing:border-box;padding:6px 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:18px;text-align:left;cursor:pointer}
.am-ctx-item:hover:not(:disabled),.am-ctx-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.am-ctx-item:disabled{opacity:.45;cursor:default}
.am-ctx-hint{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.am-ctx-sep{height:1px;margin:3px 4px;background:var(--dsw-alias-border-l1)}
.am-side-session.is-selected,.am-side-agent-row.is-selected{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 15%,transparent)}
.am-side-session.is-selected:hover,.am-side-agent-row.is-selected:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,transparent)}
.am-toast-bar{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);z-index:90;padding:7px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 96%,transparent);box-shadow:0 8px 26px rgba(0,0,0,.24);font-size:12px;color:var(--dsw-alias-label-secondary);pointer-events:none}
.am-toast-bar.is-failed{color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-label-primary));border-color:color-mix(in srgb,var(--dsw-alias-state-danger-primary,var(--dsw-alias-border-l2)) 45%,transparent)}
/* in-panel confirmation: window.confirm() is silently dropped by some mobile
   webviews, so destructive buttons ask here instead of dying without feedback.
   The mask is fixed to the viewport on purpose: on phones the host lets this
   panel grow taller than the screen, so an absolutely positioned mask gets
   centred far below the visible area (the dialog never shows up). */
.am-modal-mask{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto;background:rgba(0,0,0,.5)}
.am-modal{width:100%;max-width:340px;flex:none;margin:auto;box-sizing:border-box;padding:16px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 16px 40px rgba(0,0,0,.5)}
.am-modal-text{margin:0 0 14px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary);word-break:break-word}
.am-modal-actions{display:flex;gap:8px;justify-content:flex-end}
.am-member-modal{max-width:420px}
.am-member-modal-head{display:flex;flex-direction:column;gap:3px;margin-bottom:12px}
.am-member-modal-title{margin:0;font-size:14px;line-height:20px;font-weight:650;color:var(--dsw-alias-label-primary)}
.am-member-modal-hint{margin:0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.am-member-modal-list{display:flex;flex-direction:column;gap:2px;max-height:min(52vh,380px);overflow-y:auto;margin:0 -6px;padding:0 6px;scrollbar-width:thin}
.am-member-row{display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;border:1px solid transparent;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.am-member-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.am-member-row.is-on{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 28%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 6%,transparent)}
.am-member-check{width:15px;height:15px;flex:none;margin:0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.am-member-row-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.am-member-error{margin:10px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-danger-primary)}
.am-root.am-modal-open .am-side,.am-root.am-modal-open .am-vaults,.am-root.am-modal-open .am-room-flow{overflow:hidden}
/* narrow screens (phones): the panel is a two-column layout with a 264px rail,
   which leaves the main column ~90px wide at 360px and clips the tab strip.
   Below 720px the rail turns into a horizontal vault strip, the tabs wrap into
   a 4-per-row grid so all eight stay visible and tappable. */
@media (max-width:720px){
  .am-root{flex-direction:column}
  .am-side{width:auto;flex:none;border-right:0;border-bottom:1px solid var(--dsw-alias-border-l1)}
  .am-side-head{padding:10px 12px 6px}
  .am-side-foot{display:none}
  /* the rail becomes a horizontal strip; keep a visible slider (a touch-only
     overlay scrollbar gives no hint that more agents exist off-screen) */
  .am-vaults{flex-direction:row;gap:6px;overflow-x:auto;padding:0 12px 4px;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
  .am-vaults::-webkit-scrollbar{height:6px}
  .am-vaults::-webkit-scrollbar-track{background:transparent}
  .am-vaults::-webkit-scrollbar-thumb{border-radius:999px;background:var(--dsw-alias-border-l2)}
  .am-vaults::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-label-tertiary)}
  .am-vault{flex:0 0 auto;width:auto;max-width:190px;flex-direction:row;align-items:center;gap:6px;padding:7px 11px;border-radius:999px}
  .am-vault-name{flex:0 1 auto;min-width:0;max-width:150px}
  .am-vault-meta{display:none}
  .am-head{padding:14px 12px 10px;gap:10px;flex-wrap:wrap}
  .am-head-name{font-size:15px}
  .am-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px 4px;padding:8px 6px 0}
  .am-tab{padding:8px 2px;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .am-body{padding:12px}
  .am-empty{padding:24px 12px}
  .am-room-members{padding:8px 12px;gap:6px}
  .am-room-members-head{align-items:center;gap:8px}
  .am-room-members-label{flex-direction:row;flex:1;align-items:baseline;gap:6px;width:auto;min-width:0;padding-top:0}
  .am-choose-agents{min-height:30px}
  .am-room-flow{padding:12px 10px 16px;gap:12px}
  .am-msg{max-width:94%}
  .am-msg-avatar{width:22px;height:22px;font-size:10px}
  .am-room-compose{padding:8px 10px 12px}
  .am-compose-hint{display:none}
  .am-send{min-height:34px}
  /* thumbs need a real target: 40px tall actions, full-width text */
  .am-modal-mask{padding:16px}
  .am-modal-actions{flex-direction:column-reverse;gap:8px}
  .am-modal-actions .am-btn{width:100%;min-height:38px;justify-content:center}
}
`

    // ── locale ──────────────────────────────────────────────────────────────
    const localeListeners = new Set()
    function subscribeLocale(fn) {
      localeListeners.add(fn)
      return () => {
        localeListeners.delete(fn)
      }
    }

    function useLocale(props) {
      const [, bump] = useState(0)
      useEffect(() => subscribeLocale(() => bump(value => value + 1)), [])
      return props.t
    }

    // ── transport ───────────────────────────────────────────────────────────
    const API = (() => {
      try {
        return new URL('api/agent-memory', document.baseURI).pathname
      } catch {
        return '/api/agent-memory'
      }
    })()

    async function request(path, options) {
      const { timeout = 15000, ...rest } = options ?? {}
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeout)
      try {
        const response = await fetch(`${API}${path}`, { ...rest, redirect: 'error', signal: controller.signal })
        const text = await response.text()
        let payload
        try {
          payload = text === '' ? {} : JSON.parse(text)
        } catch {
          payload = { error: { code: 'bad-body', message: text.slice(0, 200) } }
        }
        if (!response.ok) {
          const message = payload?.error?.message ?? payload?.error?.code ?? `HTTP ${response.status}`
          const error = new Error(message)
          error.code = payload?.error?.code
          throw error
        }
        return payload
      } finally {
        clearTimeout(timer)
      }
    }

    function ago(value, locale) {
      if (!value) return ''
      const time = Date.parse(value)
      if (Number.isNaN(time)) return ''
      const seconds = Math.max(1, Math.round((Date.now() - time) / 1000))
      const zh = String(locale ?? '').toLowerCase().startsWith('zh')
      if (seconds < 60) return zh ? `${seconds} 秒前` : `${seconds}s ago`
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`
      const days = Math.round(hours / 24)
      return zh ? `${days} 天前` : `${days}d ago`
    }

    // ── room view helpers ───────────────────────────────────────────────────
    /** Distance from the bottom (px) that still counts as "following along". */
    function roomNearBottom(el, slack = 96) {
      if (el === null || el === undefined) return true
      return el.scrollHeight - el.scrollTop - el.clientHeight <= slack
    }

    /** Jump to the newest message without animation: smooth scrolling through a
        long transcript would show its first messages for a moment, then race. */
    function roomScrollToBottom(el) {
      if (el === null || el === undefined) return
      el.scrollTop = el.scrollHeight
    }

    /** What the transcript should do when the committed room data changes:
        'pin' on opening/switching (or a cleared room), 'follow' for an appended
        message while the reader is at the bottom, '' for no movement. */
    function roomScrollPlan(seen, roomId, count, tail, follow) {
      if (seen.roomId !== roomId || seen.count > count) return 'pin'
      if (count > seen.count || tail !== seen.tail) return follow ? 'follow' : ''
      return ''
    }

    /** How often the open room checks for messages written outside this panel. */
    const ROOM_POLL_MS = 5000

    /** Whether two room.read payloads show the same transcript, so the poll can
        keep the previous object and skip a re-render (and a scroll recheck). */
    function roomDataSame(a, b) {
      if (a === b) return true
      if (a === null || b === null) return false
      const roomA = a.room ?? {}
      const roomB = b.room ?? {}
      if (roomA.id !== roomB.id || roomA.name !== roomB.name || a.total !== b.total) return false
      const membersA = roomA.members ?? []
      const membersB = roomB.members ?? []
      if (membersA.length !== membersB.length || membersA.some((id, index) => id !== membersB[index])) return false
      const messagesA = Array.isArray(a.messages) ? a.messages : []
      const messagesB = Array.isArray(b.messages) ? b.messages : []
      if (messagesA.length !== messagesB.length) return false
      // Message text is append-only, so identities plus the dispatch badge sizes
      // are enough: a new reply changes the list, and a dispatch result patches
      // annotations onto an existing message without changing its id. Comparing
      // the whole transcript as JSON every few seconds would copy every message.
      for (let index = 0; index < messagesA.length; index += 1) {
        const left = messagesA[index]
        const right = messagesB[index]
        if (left.id !== right.id) return false
        if ((left.dispatched?.length ?? 0) !== (right.dispatched?.length ?? 0)) return false
        if ((left.dispatchFailed?.length ?? 0) !== (right.dispatchFailed?.length ?? 0)) return false
      }
      return true
    }

    /** Lead of the active team project bound to a room, or '' when the room is
        not part of a team. Project data already carries the lead, so the badge
        needs no extra storage and disappears with the project. */
    function roomLeadOf(projects, roomId) {
      if (!roomId) return ''
      const list = Array.isArray(projects) ? projects : []
      const project = list.find(item => item.status === 'active' && item.roomId === roomId)
      return typeof project?.lead === 'string' ? project.lead : ''
    }

    /** Whether an agent is already the lead or a member of another active
        team. Archived projects release their people, so they do not count.
        `exceptProjectId` keeps the current team's own roster available; the
        caller excludes its own lead/members separately. */
    function teamMemberTaken(projects, agentId, exceptProjectId = '') {
      if (typeof agentId !== 'string' || agentId === '') return false
      const list = Array.isArray(projects) ? projects : []
      return list.some(project => {
        if (project?.status !== 'active') return false
        if (project.id === exceptProjectId) return false
        if (project.lead === agentId) return true
        return (project.members ?? []).includes(agentId)
      })
    }

    /** Add-member candidates: agents not already taken by another active team
        and not explicitly excluded (the current lead/members). */
    function teamRosterCandidates(projects, agents, exceptProjectId = '', excludeIds = []) {
      const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : [])
      return (Array.isArray(agents) ? agents : []).filter(agent => {
        const id = agent?.id
        if (typeof id !== 'string' || id === '') return false
        if (excluded.has(id)) return false
        return !teamMemberTaken(projects, id, exceptProjectId)
      })
    }

    /** What the team compact button does. Three states: compact on -> expand
        everything; compact off but a project is collapsed (single-expanded
        state) -> expand everything; otherwise -> compact on. */
    function teamsCompactAction(compact, hasCollapsed) {
      if (compact) return 'expand-all'
      if (hasCollapsed) return 'expand-all'
      return 'compact'
    }

    /** Project ids to collapse after clicking `clickedId` while compact is on:
        every other active project, so exactly the clicked one stays open. */
    function teamsCompactFocus(projects, clickedId) {
      return (Array.isArray(projects) ? projects : [])
        .filter(project => project?.status === 'active' && project.id !== clickedId)
        .map(project => project.id)
    }

    /** Membership draft compared with the room's stored member list. `join`
        lists agents to add, `leave` lists agents to remove; both keep the
        order of the list they came from. Pure so the dialog can be tested
        without a DOM or a backend call. */
    function roomMemberDiff(current, draft) {
      const before = Array.isArray(current) ? current : []
      const after = Array.isArray(draft) ? draft : []
      return {
        join: after.filter(id => !before.includes(id)),
        leave: before.filter(id => !after.includes(id)),
      }
    }

    /** Backoff for sync failure diagnostics: 5s, doubling to a 5min cap. */
    function diagDelayMs(failures) {
      const step = Math.min(Math.max(Number(failures) || 1, 1) - 1, 6)
      return Math.min(300000, 5000 * 2 ** step)
    }

    /** Escape a value for HTML text or a double-quoted attribute. */
    function escape(value) {
      return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
    }

    /** CSS selector-safe session id: host ids are UUID-shaped, so anything
        with quotes, brackets or whitespace never reaches style.textContent. */
    function cssSessionId(value) {
      return typeof value === 'string' && /^[A-Za-z0-9._:-]+$/.test(value) ? value : ''
    }

    /** Bound sessions to hide from the host's workspace list.
     *
     * The `/state` payload paginates `bindings` (50 rows, deliberate: `test-store`
     * asserts it stays paginated), so using it here left every binding beyond the
     * newest 50 visible — the oldest conversations of team agents stayed in the
     * workspace list. The sidebar already fetches `bound.list`, which is the
     * complete set, so the stylesheet is built from that instead.
     *
     * Hiding is only safe while our own section is mounted: an unmounted section
     * plus this stylesheet would remove the conversations from the UI entirely. */
    function hiddenBoundSessionIds(agents, hideBound, mounted) {
      if (hideBound === false || mounted === false) return []
      const out = []
      const seen = new Set()
      for (const agent of Array.isArray(agents) ? agents : []) {
        for (const session of Array.isArray(agent?.sessions) ? agent.sessions : []) {
          const id = cssSessionId(session?.sessionId)
          if (id === '' || seen.has(id)) continue
          seen.add(id)
          out.push(id)
        }
      }
      return out
    }

    /** The stylesheet that removes hidden conversations from the host list. */
    function hiddenRowsCss(ids) {
      return (Array.isArray(ids) ? ids : [])
        .filter(id => id !== '')
        .map(id => `[data-row-key="session:${id}"]{display:none!important}`)
        .join('')
    }

    /** Identify the focused sidebar row across an innerHTML rebuild. The key is
        a JSON tuple so a session in an agent block and one in a project block
        do not collide; no selector escaping is needed to compare it. */
    function focusKeyOf(el) {
      if (el === null || el === undefined || typeof el.closest !== 'function') return ''
      const node = el.closest('[data-session],[data-agent],[data-action]')
      if (node === null) return ''
      const attr = name => {
        const value = typeof node.getAttribute === 'function' ? node.getAttribute(name) : null
        return value ?? ''
      }
      const action = attr('data-action')
      const session = attr('data-session')
      const agentNode = node.closest('[data-agent]')
      const projectNode = node.closest('[data-project]')
      const agent = agentNode === null ? '' : agentNode.getAttribute('data-agent') ?? ''
      const project = projectNode === null ? '' : projectNode.getAttribute('data-project') ?? ''
      if (action === '' && session === '' && agent === '' && project === '') return ''
      return JSON.stringify([action, session, agent, project])
    }

    /** Restore focus to the row identified by focusKeyOf after a rebuild. */
    function restoreFocus(root, key) {
      if (root === null || root === undefined || key === '' || typeof root.querySelectorAll !== 'function') return false
      let parsed
      try {
        parsed = JSON.parse(key)
      } catch {
        return false
      }
      if (!Array.isArray(parsed) || parsed.length !== 4) return false
      let nodes
      try {
        nodes = root.querySelectorAll('[data-session],[data-agent],[data-action]')
      } catch {
        return false
      }
      for (const node of nodes) {
        if (focusKeyOf(node) !== key) continue
        if (typeof node.focus !== 'function') continue
        node.focus()
        return true
      }
      return false
    }

    /** First child of a sidebar region that is not one of this plugin's two
        sections. `firstElementChild` returned our own team block after the first
        mount, so every 5s sync "moved" both sections in front of it again; that
        reinsertion reset the team list's scroll. Skipping our own ids keeps the
        anchor stable and mount() idempotent. */
    function sidebarAnchorOf(children) {
      for (const child of children) {
        const id = child?.id
        if (id !== 'am-sidebar-agents' && id !== 'am-side-teams') return child
      }
      return null
    }

    /** Scroll offset of one imperatively rendered sidebar list. */
    function listScrollTop(node) {
      const list = node?.querySelector?.('.am-side-agents-list') ?? null
      return list === null ? 0 : list.scrollTop
    }

    /** Put a list back where the reader left it after its host was moved. */
    function restoreListScroll(node, value) {
      if (!(value > 0)) return false
      const list = node?.querySelector?.('.am-side-agents-list') ?? null
      if (list === null) return false
      list.scrollTop = value
      return true
    }

    /** First visible character of a name, for the little avatar circles. */
    function initialOf(name) {
      return Array.from(String(name ?? '').trim())[0] ?? '?'
    }

    /** Day label for the separator between message groups. */
    function roomDayLabel(value, locale, t) {
      const time = Date.parse(value)
      if (Number.isNaN(time)) return ''
      const date = new Date(time)
      const now = new Date()
      // UTC midnights of the local calendar dates: immune to DST hour shifts.
      const dayStart = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
      const todayStart = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
      const days = Math.round((todayStart - dayStart) / 86400000)
      if (days === 0) return t('roomToday')
      if (days === 1) return t('roomYesterday')
      const zh = String(locale ?? '').toLowerCase().startsWith('zh')
      return date.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    }

    // ── controls ────────────────────────────────────────────────────────────
    function Switch(props) {
      return h(
        'label',
        { className: 'am-switch', title: props.hint },
        h('input', {
          type: 'checkbox',
          role: 'switch',
          'aria-checked': props.checked ? 'true' : 'false',
          checked: props.checked === true,
          disabled: props.disabled === true,
          onChange: event => props.onChange(event.target.checked),
        }),
        h('span', null, props.label),
      )
    }

    function Field(props) {
      return h('label', { className: 'am-field' }, h('span', { className: 'am-label' }, props.label), props.children)
    }

    // ── page ────────────────────────────────────────────────────────────────
    const copyText = async text => {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {}
      return false
    }

    function Panel(props) {
      const t = useLocale(props)
      const locale = typeof props.getLocale === 'function' ? props.getLocale() : ''
      // The sidebar has two entries: the agent panel (default) and a rooms-only
      // panel that opens straight into the room list. The host renders the same
      // component under a different main-slot key, so `mode` only changes the
      // initial view and hides the agents/rooms switch.
      const roomEntry = props.mode === 'rooms'
      const [data, setData] = useState(null)
      const [failure, setFailure] = useState('')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState('')
      const [tab, setTab] = useState('memory')
      const [selectedId, setSelectedId] = useState('')
      const [memoryDraft, setMemoryDraft] = useState('')
      const [entries, setEntries] = useState([])
      const [query, setQuery] = useState('')
      const [results, setResults] = useState(null)
      const [editor, setEditor] = useState(null)
      const [creating, setCreating] = useState(false)
      const [draftName, setDraftName] = useState('')
      const [draftDesc, setDraftDesc] = useState('')
      const [dirDraft, setDirDraft] = useState('')
      const [kbVersion, setKbVersion] = useState(0)
      const [view, setView] = useState(roomEntry ? 'rooms' : 'agents')
      const [rooms, setRooms] = useState([])
      const [roomId, setRoomId] = useState('')
      const [roomData, setRoomData] = useState(null)
      const [roomDraft, setRoomDraft] = useState('')
      const [roomName, setRoomName] = useState('')
      const [roomCreating, setRoomCreating] = useState(false)
      const [roomVersion, setRoomVersion] = useState(0)
      // Member management is a draft: the chips are read-only shortcuts into a
      // dialog, and nothing is written until the user confirms the diff.
      const [memberOpen, setMemberOpen] = useState(false)
      const [memberDraft, setMemberDraft] = useState([])
      // The membership snapshot the draft was built from. Diffing against this
      // instead of the live room.members means a member who joined elsewhere
      // while the dialog was open is never treated as a leave on Confirm.
      const [memberBase, setMemberBase] = useState([])
      const [memberSaving, setMemberSaving] = useState(false)
      const [memberError, setMemberError] = useState('')
      // Scroll state for the room transcript: the ref is the scroll container,
      // `roomFollow` is true while the reader sits near the bottom, and
      // `roomSeen` remembers the committed tail so an appended message can be
      // told apart from opening or switching a room.
      const roomFlowRef = useRef(null)
      const roomFollow = useRef(true)
      const roomSeen = useRef({ roomId: '', count: -1, tail: '' })
      // Team projects and rooms, for the agent list, the agent header and the room page.
      const [teamProjects, setTeamProjects] = useState([])
      const [teamRooms, setTeamRooms] = useState([])
      // Bound conversations of every agent, for the project dropdown's sessions.
      const [boundAgents, setBoundAgents] = useState([])
      // Which project blocks are expanded in the left list; collapsed by default.
      const [projectOpen, setProjectOpen] = useState({})
      const [journal, setJournal] = useState([])
      const [journalEditor, setJournalEditor] = useState(null)
      const [journalVersion, setJournalVersion] = useState(0)
      const [sessionsInfo, setSessionsInfo] = useState({ sessions: [], workspaces: [] })
      const [sessionsWorkspace, setSessionsWorkspace] = useState('')
      const [sessionsVersion, setSessionsVersion] = useState(0)
      // Recall tab: results are index-only, so they never touch the prompt.
      const recallSeq = useRef(0)
      const [recallData, setRecallData] = useState(null)
      const [recallQuery, setRecallQuery] = useState('')
      const [recallSource, setRecallSource] = useState('')
      const [recallSince, setRecallSince] = useState('')
      const [recallDetail, setRecallDetail] = useState(null)
      const [indexData, setIndexData] = useState(null)
      const [semanticData, setSemanticData] = useState(null)
      const [semanticBusy, setSemanticBusy] = useState(false)
      const [modelJob, setModelJob] = useState(null)
      const [indexVersion, setIndexVersion] = useState(0)
      // Edited threshold draft; empty means "show the stored value".
      const [sleepDraft, setSleepDraft] = useState('')
      const [sleepChunkDraft, setSleepChunkDraft] = useState('')
      const [sleepUnderDraft, setSleepUnderDraft] = useState('')
      const [sleepMinSavedDraft, setSleepMinSavedDraft] = useState('')
      // null until the user touches a field: the card shows the persisted values
      // straight from memory.index, so a stale panel can never "save" old numbers.
      const [tuningDraft, setTuningDraft] = useState(null)
      const [sessionList, setSessionList] = useState(null)
      const [aliasData, setAliasData] = useState(null)
      const [aliasKey, setAliasKey] = useState('')
      const [aliasTargets, setAliasTargets] = useState('')
      const draftKey = useRef('')
      const alive = useRef(true)
      // window.confirm() is silently dropped in some embedded/mobile webviews,
      // which made destructive buttons look dead. Ask inside the panel instead.
      const [confirmView, setConfirmView] = useState(null)
      const confirmResolve = useRef(null)

      const askConfirm = useCallback(
        text =>
          new Promise(resolve => {
            confirmResolve.current = resolve
            setConfirmView({ text })
          }),
        [],
      )

      const settleConfirm = useCallback(ok => {
        const resolve = confirmResolve.current
        confirmResolve.current = null
        setConfirmView(null)
        if (resolve) resolve(ok)
      }, [])

      useEffect(() => {
        if (!confirmView) return undefined
        const onKey = event => {
          if (event.key === 'Escape') settleConfirm(false)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [confirmView, settleConfirm])

      // The member dialog owns an unsaved draft: Escape, the mask and Cancel
      // all discard it without writing. While a save is in flight closing is
      // disabled so the request cannot outlive the dialog.
      useEffect(() => {
        if (!memberOpen) return undefined
        const onKey = event => {
          if (event.key !== 'Escape' || memberSaving) return
          setMemberOpen(false)
          setMemberDraft([])
          setMemberBase([])
          setMemberError('')
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [memberOpen, memberSaving])

      useEffect(() => {
        if (!memberOpen) return undefined
        const previous = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.body.style.overflow = previous
        }
      }, [memberOpen])

      // Opening another room must never carry the previous room's draft over.
      useEffect(() => {
        setMemberOpen(false)
        setMemberDraft([])
        setMemberBase([])
        setMemberError('')
        setMemberSaving(false)
      }, [roomId])

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      // The sidebar "+" button opens this panel and asks for the create form.
      // The panel may not be mounted yet, so the request is kept until it is.
      useEffect(() => {
        const handler = () => {
          setView('agents')
          setTab('memory')
          setCreating(true)
          setDraftName('')
          setDraftDesc('')
        }
        sidebarBridge.onRequestCreateAgent = handler
        if (sidebarBridge.createAgent) {
          sidebarBridge.createAgent = false
          handler()
        }
        return () => {
          if (sidebarBridge.onRequestCreateAgent === handler) sidebarBridge.onRequestCreateAgent = null
        }
      }, [])

      const applyState = useCallback(next => {
        if (!next || !alive.current) return
        setData(next)
        setSelectedId(current => {
          if (current !== '' && next.vaults.some(item => item.id === current)) return current
          if (next.activeVault !== '') return next.activeVault
          return next.vaults.length > 0 ? next.vaults[0].id : ''
        })
      }, [])

      const reload = useCallback(async () => {
        try {
          const payload = await request('/state')
          applyState(payload.state)
          setFailure('')
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }, [applyState])

      useEffect(() => {
        void reload()
      }, [reload])

      const call = useCallback(
        async (op, args, options) => {
          setBusy(op)
          setNotice('')
          try {
            const payload = await request('/op', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ op, args: args ?? {} }),
              // A full reindex embeds thousands of rows (~60s); the default
              // 15s abort turned that into "signal is aborted without reason".
              timeout: options?.timeout ?? 15000,
            })
            applyState(payload.state)
            setFailure('')
            return payload.value
          } catch (error) {
            setNotice('')
            setFailure(String(error?.message ?? error))
            return undefined
          } finally {
            setBusy('')
          }
        },
        [applyState],
      )

      const vault = useMemo(() => (data ? data.vaults.find(item => item.id === selectedId) ?? null : null), [data, selectedId])
      const usage = useMemo(
        () => (data && vault ? (data.bindings ?? []).filter(item => item.agentId === vault.id) : []),
        [data, vault],
      )

      useEffect(() => {
        if (!vault) return
        const key = `${vault.id}@${vault.memoryUpdatedAt}@${vault.memory.length}`
        if (draftKey.current === key) return
        draftKey.current = key
        setMemoryDraft(vault.memory.replace(/\s+$/, ''))
      }, [vault])

      useEffect(() => {
        if (!vault || tab !== 'knowledge') return
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'knowledge.list', args: {} }),
        })
          .then(payload => {
            if (!live) return
            setEntries(payload.value?.entries ?? [])
            applyState(payload.state)
          })
          .catch(error => {
            if (live) setFailure(String(error?.message ?? error))
          })
        return () => {
          live = false
        }
      }, [vault?.id, tab, kbVersion, applyState])

      // rooms and the private journal load lazily, only while their view is open
      useEffect(() => {
        if (view !== 'rooms') return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'room.list', args: {} }),
        })
          .then(payload => {
            if (!live) return
            const list = payload.value?.rooms ?? []
            setRooms(list)
            // The rooms-only entry starts on the list and waits for a click;
            // the agent panel keeps opening its first room when switching tabs.
            setRoomId(current =>
              current !== '' && list.some(item => item.id === current) ? current : roomEntry ? '' : list[0]?.id ?? '',
            )
          })
          .catch(error => {
            if (live) setFailure(String(error?.message ?? error))
          })
        return () => {
          live = false
        }
      }, [view, roomVersion])

      // Conversations per agent, so a project block can show where its members
      // are working without opening each agent first.
      useEffect(() => {
        if (view !== 'agents' || data?.capabilities?.sessions !== true) return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'bound.list', args: {} }),
        })
          .then(payload => {
            if (live) setBoundAgents(payload.value?.agents ?? [])
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [view, teamProjects.length, data?.capabilities?.sessions])

      // Team membership powers the agent list badge and the agent header; the
      // panel only reads it here, the Team tab is where projects are managed.
      useEffect(() => {
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'team.state', args: {} }),
        })
          .then(payload => {
            if (!live) return
            setTeamProjects(payload.value?.projects ?? [])
            setTeamRooms(payload.value?.rooms ?? [])
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [view, roomVersion])

      // Room transcripts also change from outside this panel (an agent speaks
      // through agent_room), so the open room polls while it is on screen. The
      // scroll effect below follows the append only when the reader is near the
      // bottom, which makes the poll safe to run while someone reads history.
      useEffect(() => {
        if (view !== 'rooms' || roomId === '') {
          if (roomId === '') setRoomData(null)
          return undefined
        }
        let live = true
        let timer = 0
        const load = () => {
          request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'room.read', args: { id: roomId } }),
          })
            .then(payload => {
              if (!live) return
              const next = payload.value ?? null
              setRoomData(current => (roomDataSame(current, next) ? current : next))
            })
            .catch(error => {
              if (live) setFailure(String(error?.message ?? error))
            })
            .finally(() => {
              if (live) timer = setTimeout(load, ROOM_POLL_MS)
            })
        }
        load()
        return () => {
          live = false
          clearTimeout(timer)
        }
      }, [view, roomId, roomVersion])

      // Scrolling the transcript is a layout concern, so it runs in a layout
      // effect: the DOM is final but the frame has not painted yet, which means
      // opening a 50-message room shows the newest line directly instead of
      // flashing the top. A timeout would only guess when layout is done.
      // Opening or switching a room always pins to the bottom; a message that
      // arrives later (send, reload) follows only if the reader was already
      // near the bottom, so reading history is never yanked back.
      useLayoutEffect(() => {
        const flow = roomFlowRef.current
        if (view !== 'rooms' || roomData === null || flow === null) {
          roomFollow.current = true
          roomSeen.current = { roomId: '', count: -1, tail: '' }
          return
        }
        const messages = Array.isArray(roomData.messages) ? roomData.messages : []
        const tail = messages.length > 0 ? (messages[messages.length - 1].id ?? '') : ''
        const plan = roomScrollPlan(roomSeen.current, roomData.room.id, messages.length, tail, roomFollow.current)
        roomSeen.current = { roomId: roomData.room.id, count: messages.length, tail }
        if (plan === '') return
        roomScrollToBottom(flow)
        roomFollow.current = true
      }, [view, roomData])

      const trackRoomScroll = useCallback(event => {
        roomFollow.current = roomNearBottom(event.currentTarget)
      }, [])

      useEffect(() => {
        if (!vault || tab !== 'journal') return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'journal.list', args: { id: vault.id } }),
        })
          .then(payload => {
            if (live) setJournal(payload.value?.entries ?? [])
          })
          .catch(error => {
            if (live) setFailure(String(error?.message ?? error))
          })
        return () => {
          live = false
        }
      }, [vault?.id, tab, journalVersion])

      useEffect(() => {
        // A different agent may live in other workspaces; let the fetch pick
        // the most recent one instead of keeping the previous agent's choice.
        setSessionsWorkspace('')
      }, [vault?.id])

      useEffect(() => {
        // A recall result belongs to the agent it was run for: switching agents
        // must never leave the previous agent's hits on screen. Invalidate any
        // answer still in flight, then re-run the same query when there is one.
        recallSeq.current += 1
        setRecallData(null)
        setRecallDetail(null)
        if (recallQuery.trim() !== '') void runRecall(vault?.id)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [vault?.id])

      useEffect(() => {
        if (!vault || tab !== 'sessions') return undefined
        let live = true
        // A previous agent's list must not linger while the new one loads:
        // that looked exactly like "switching agents does nothing".
        setSessionsInfo({ sessions: [], workspaces: [] })
        Promise.all([
          request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'agent.sessions', args: { id: vault.id } }),
          }),
          request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'workspace.list', args: {} }),
          }),
        ])
          .then(([sessionPayload, workspacePayload]) => {
            if (!live) return
            const sessions = sessionPayload.value?.sessions ?? []
            const workspaces = workspacePayload.value?.workspaces ?? []
            setSessionsInfo({ sessions, workspaces })
            setSessionsWorkspace(current => {
              if (current !== '' && workspaces.some(item => item.id === current)) return current
              const recent = sessions.find(item => item.workspaceId !== '')
              return recent?.workspaceId ?? workspaces[0]?.id ?? ''
            })
          })
          .catch(error => {
            if (live) setFailure(String(error?.message ?? error))
          })
        return () => {
          live = false
        }
      }, [vault?.id, tab, sessionsVersion])

      useEffect(() => {
        if (tab !== 'recall') return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'memory.index', args: {} }),
        })
          .then(payload => {
            if (live) setIndexData(payload.value ?? null)
          })
          .catch(error => {
            if (live) setFailure(String(error?.message ?? error))
          })
        return () => {
          live = false
        }
      }, [tab, indexVersion])

      useEffect(() => {
        if (tab !== 'recall') return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'memory.model', args: { action: 'status' } }),
        })
          .then(payload => {
            if (live) setSemanticData(payload.value ?? null)
          })
          .catch(error => {
            if (live) setSemanticData(null)
          })
        return () => {
          live = false
        }
      }, [tab, indexVersion])

      useEffect(() => {
        if (tab !== 'recall') return undefined
        let live = true
        // The list belongs to the agent on screen, not to the global active
        // one: without the id it always showed the same agent's conversations.
        setSessionList(null)
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'memory.sessions', args: { id: vault?.id ?? '' } }),
        })
          .then(payload => {
            if (live) setSessionList(payload.value?.sessions ?? [])
          })
          .catch(error => {
            if (live) setSessionList([])
          })
        return () => {
          live = false
        }
      }, [tab, indexVersion, vault?.id])

      useEffect(() => {
        if (tab !== 'recall') return undefined
        let live = true
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'memory.aliases', args: {} }),
        })
          .then(payload => {
            if (live) setAliasData(payload.value?.table ?? null)
          })
          .catch(error => {
            if (live) setAliasData(null)
          })
        return () => {
          live = false
        }
      }, [tab, indexVersion])

      useEffect(() => {
        if (data) setDirDraft(data.knowledgeDirConfigured ?? '')
      }, [data?.knowledgeDirConfigured])

      const select = id => {
        setSelectedId(id)
        setEditor(null)
        setResults(null)
        setQuery('')
      }

      const nameOfVault = id => (data?.vaults ?? []).find(item => item.id === id)?.name ?? id
      const teamOfAgent = id => {
        for (const project of teamProjects) {
          if (project.status !== 'active') continue
          if (project.lead === id || (project.members ?? []).includes(id)) return project
        }
        return null
      }
      const teamLineOfAgent = id => {
        const project = teamOfAgent(id)
        if (project === null) return ''
        const role = project.lead === id ? t('teamLead') : t('teamMembers')
        const room = teamRooms.find(item => item.id === project.roomId)
        return `${t('team')}${t('labelSep')}${project.name} · ${role}${room === undefined ? '' : ` · ${t('teamRoom')}${t('labelSep')}${room.name}`}`
      }

      const openRoom = id => {
        setRoomId(id)
        setRoomDraft('')
      }

      const createRoom = async () => {
        const name = roomName.trim()
        if (name === '') return
        const created = await call('room.create', { name })
        setRoomCreating(false)
        setRoomName('')
        setRoomVersion(value => value + 1)
        if (created?.id) setRoomId(created.id)
      }

      const deleteRoom = async () => {
        if (!roomData?.room) return
        if (!(await askConfirm(`${t('deleteRoom')} “${roomData.room.name}”?`))) return
        await call('room.delete', { id: roomData.room.id })
        setRoomId('')
        setRoomData(null)
        setRoomVersion(value => value + 1)
      }

      const sendRoom = async () => {
        const text = roomDraft.trim()
        if (text === '' || roomId === '') return
        const sent = await call('room.say', { id: roomId, text })
        if (sent) {
          setRoomDraft('')
          // Sending is an explicit "show me the newest line": follow the append
          // even if the reader had scrolled up before typing.
          roomFollow.current = true
          setRoomVersion(value => value + 1)
        }
      }

      const openMemberManager = () => {
        if (!roomData?.room) return
        const members = [...(roomData.room.members ?? [])]
        setMemberBase(members)
        setMemberDraft(members)
        setMemberError('')
        setMemberOpen(true)
      }

      const closeMemberManager = useCallback(() => {
        if (memberSaving) return
        setMemberOpen(false)
        setMemberDraft([])
        setMemberBase([])
        setMemberError('')
      }, [memberSaving])

      const toggleMemberDraft = agentId => {
        if (memberSaving) return
        setMemberError('')
        setMemberDraft(current =>
          current.includes(agentId) ? current.filter(item => item !== agentId) : [...current, agentId],
        )
      }

      const confirmMemberDraft = async () => {
        if (!roomData?.room || memberSaving) return
        const room = roomData.room
        // Diff against the snapshot taken when the dialog opened: a member who
        // joined elsewhere during the dialog is absent from both sides, so the
        // confirm leaves them alone instead of silently removing them.
        const diff = roomMemberDiff(memberBase, memberDraft)
        if (diff.join.length === 0 && diff.leave.length === 0) {
          closeMemberManager()
          return
        }
        setMemberSaving(true)
        setMemberError('')
        const failures = []
        const applyMemberOp = async (op, member) => {
          try {
            const payload = await request('/op', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ op, args: { id: room.id, member } }),
            })
            if (payload.state) applyState(payload.state)
          } catch (error) {
            failures.push(`${member}: ${String(error?.message ?? error)}`)
          }
        }
        for (const member of diff.join) await applyMemberOp('room.join', member)
        for (const member of diff.leave) await applyMemberOp('room.leave', member)

        // Re-read even after a partial failure so the dialog (and the room
        // header) reflect what actually landed; the draft stays editable.
        let refreshed = false
        try {
          const payload = await request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'room.read', args: { id: room.id } }),
          })
          if (payload.state) applyState(payload.state)
          if (payload.value) setRoomData(payload.value)
          refreshed = true
        } catch {
          /* the next poll will retry; the failure is reported below */
        }
        setMemberSaving(false)
        setRoomVersion(value => value + 1)
        if (!refreshed) failures.push(t('loadFailed'))
        if (failures.length > 0) {
          setMemberError(`${t('manageFailed')} ${failures.join('; ')}`)
          return
        }
        setMemberOpen(false)
        setMemberDraft([])
        setMemberBase([])
        setNotice(t('noticeSaved'))
      }

      const sessionsUi = () => (typeof props.uiWorkspace === 'function' ? props.uiWorkspace() : undefined)

      const openBoundSession = sessionId => {
        const ui = sessionsUi()
        if (!ui || typeof ui.openSession !== 'function') {
          setFailure(t('sessionsNoWorkspace'))
          return
        }
        ui.openSession(sessionId)
      }

      const newBoundSession = async () => {
        if (!vault) return
        const ui = sessionsUi()
        if (!ui || typeof ui.openSession !== 'function') {
          setFailure(t('sessionsNoWorkspace'))
          return
        }
        const created = await call('agent.newSession', { id: vault.id, workspaceId: sessionsWorkspace })
        if (created?.sessionId) {
          ui.openSession(created.sessionId)
          setSessionsVersion(value => value + 1)
        }
      }

      const switchWorkspace = async workspaceId => {
        if (workspaceId === '') return
        const ui = sessionsUi()
        if (!ui || typeof ui.openWorkspace !== 'function') {
          setFailure(t('sessionsNoWorkspace'))
          return
        }
        try {
          await ui.openWorkspace(workspaceId)
        } catch (error) {
          setFailure(String(error?.message ?? error))
        }
      }

      const saveHideBound = async checked => {
        await call('settings.save', { hideBoundSessions: checked })
      }

      const saveFoldEveryTurn = async checked => {
        await call('settings.save', { sleep: { foldEveryTurn: checked } })
      }

      const saveTranscripts = async checked => {
        await call('settings.save', { transcripts: checked })
        setIndexVersion(current => current + 1)
      }

      const saveSleep = async patch => {
        await call('settings.save', { sleep: patch })
      }

      const unbindBoundSession = async sessionId => {
        await unbindSession(sessionId)
        setSessionsVersion(value => value + 1)
      }

      const setArchive = async (sessionId, level) => {
        const value = await call('archive.set', { sessionId, level })
        if (value) setSessionsVersion(item => item + 1)
      }

      const journalOpen = async entryId => {
        if (!vault) return
        const entry = await call('journal.read', { id: vault.id, entry: entryId })
        if (entry) setJournalEditor({ id: entry.id, title: entry.title, text: entry.text })
      }

      const journalNew = () => setJournalEditor({ id: '', title: '', text: '' })

      const journalSave = async () => {
        if (!vault || !journalEditor) return
        if (journalEditor.text.trim() === '') return
        const saved = await call('journal.write', { id: vault.id, title: journalEditor.title, text: journalEditor.text })
        if (saved) {
          setJournalEditor(null)
          setJournalVersion(value => value + 1)
          setNotice(t('noticeSaved'))
        }
      }

      const journalDelete = async () => {
        if (!vault || !journalEditor || journalEditor.id === '') return
        if (!(await askConfirm(t('deleteEntry')))) return
        const removed = await call('journal.delete', { id: vault.id, entry: journalEditor.id })
        if (removed) {
          setJournalEditor(null)
          setJournalVersion(value => value + 1)
        }
      }

      const saveMemory = async () => {
        if (!vault) return
        const value = await call('memory.save', { id: vault.id, content: memoryDraft })
        if (value) setNotice(t('noticeSaved'))
      }

      const createVault = async () => {
        const name = draftName.trim()
        if (name === '') return
        const created = await call('vault.create', { name, description: draftDesc })
        if (created?.id) {
          setSelectedId(created.id)
          setTab('memory')
        }
        setCreating(false)
        setDraftName('')
        setDraftDesc('')
      }

      const unbindSession = async sessionId => {
        await call('binding.set', { sessionId, agentId: '' })
      }

      const deleteVault = async () => {
        if (!vault) return
        if (!(await askConfirm(t('deleteVaultConfirm').replace('{name}', vault.name)))) return
        const removed = await call('vault.delete', { id: vault.id, deleteKnowledge: false })
        if (removed) {
          setTab('memory')
          setEditor(null)
        }
      }

      const toggleInherit = async checked => {
        if (!vault) return
        await call('vault.activate', { id: checked ? vault.id : '' })
      }

      // `agentId` is passed in rather than read from `vault`: the switch effect
      // fires before the next data poll, and a closure over the previous
      // `vault` is exactly how this page used to stay pinned to one agent.
      const runRecall = async agentId => {
        const target = agentId ?? (vault?.id ?? '')
        if (target === '') return
        const text = recallQuery.trim()
        if (text === '') {
          setRecallData(null)
          setRecallDetail(null)
          return
        }
        const run = ++recallSeq.current
        const found = await call('memory.recall', {
          id: target,
          query: text,
          limit: 25,
          source: recallSource === '' ? undefined : recallSource,
          since: recallSince === '' ? undefined : recallSince,
        })
        // A slower answer for the agent we just left must not land on screen.
        if (run !== recallSeq.current) return
        setRecallData(found ?? null)
        setRecallDetail(null)
      }

      const openRecallHit = async hit => {
        if (!vault) return
        if (recallDetail !== null && recallDetail.id === hit.id && recallDetail.src === hit.src) {
          setRecallDetail(null)
          return
        }
        const opened = await call('memory.open', { id: vault.id, src: hit.src, entry: hit.id })
        const entry = opened?.entry ?? null
        let message = null
        if (hit.hit !== undefined && hit.sessionId !== undefined) {
          const found = await call('memory.message', { id: vault.id, sessionId: hit.sessionId, seq: hit.hit.seq })
          message = found?.message ?? null
        }
        setRecallDetail(
          entry === null
            ? null
            : {
                ...entry,
                sessionId: entry.sessionId ?? hit.sessionId ?? '',
                via: hit.via,
                why: hit.why ?? null,
                hit: hit.hit ?? null,
                message,
              },
        )
      }

      const goToSession = async sessionId => {
        const ui = sessionsUi()
        if (ui === undefined || typeof ui.openSession !== 'function' || sessionId === '') return
        await ui.openSession(sessionId)
      }

      const toggleSession = async (sessionId, include) => {
        // The op validates the session against a vault; without the selected id
        // the host falls back to the default agent, so toggling a conversation
        // that belongs to any other agent either fails or lands on the wrong
        // one — while the checkbox below would still flip.
        if (!vault) return
        const written = await call('memory.transcript', { id: vault.id, sessionId, include })
        if (written === undefined) return
        setSessionList(current =>
          current === null ? current : current.map(item => (item.sessionId === sessionId ? { ...item, included: written.included ?? include } : item)),
        )
        setIndexVersion(current => current + 1)
      }

      const saveAlias = async () => {
        const key = aliasKey.trim()
        if (key === '') return
        const written = await call('memory.alias', { key, targets: aliasTargets })
        if (written === undefined) return
        setAliasData(written.table ?? null)
        setAliasKey('')
        setAliasTargets('')
        setNotice(t('recallAliasSaved'))
        setIndexVersion(current => current + 1)
      }

      const deleteAlias = async key => {
        const removed = await call('memory.alias', { key, remove: true })
        if (removed === undefined) return
        setAliasData(removed.table ?? null)
        setIndexVersion(current => current + 1)
      }

      const rebuildIndex = async () => {
        const rebuilt = await call('memory.reindex', {}, { timeout: 600000 })
        if (rebuilt !== undefined) setIndexVersion(current => current + 1)
      }

      /**
       * Heat, dedupe and MMR are all "off or subtle" by default, so the card is a
       * flat row of three controls rather than a form — the point is to let a
       * curious user turn one knob and re-run a search, not to configure a ranker.
       */
      const tuning = tuningDraft ?? indexData?.settings ?? { heat: 0.25, dedupe: 0, mmr: 0 }

      const toggleSessions = async checked => {
        const saved = await call('recall.save', { recall: { sessions: checked } })
        if (saved === undefined) return
        setIndexData(saved)
        setIndexVersion(current => current + 1)
      }

      const saveTuning = async () => {
        const saved = await call('recall.save', {
          recall: {
            heat: Number(tuning.heat),
            dedupe: Number(tuning.dedupe),
            mmr: Number(tuning.mmr),
          },
        })
        if (saved === undefined) return
        setTuningDraft(null)
        setIndexVersion(current => current + 1)
      }

      /**
       * Loading the model and syncing vectors are one op on purpose: the model is
       * 24 MB of local weights, and a panel that only reports "ready" without a way
       * to build the vector file leaves the first search paying the embedding cost.
       */
      /** Panel-state-free op call: `memory.model` answers with a job object,
       *  not a store snapshot, so it must bypass `call()` (which applies state). */
      const modelOp = async args => {
        try {
          const payload = await request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'memory.model', args: args ?? {} }),
          })
          return payload?.value
        } catch (error) {
          setFailure(String(error?.message ?? error))
          return undefined
        }
      }

      const downloadModel = async () => {
        setFailure('')
        setModelJob({ state: 'running', current: '', files: [], error: '' })
        const started = await modelOp({ action: 'download' })
        if (started) setModelJob(started)
        for (let tick = 0; tick < 900; tick += 1) {
          await new Promise(resolve => setTimeout(resolve, 2000))
          const status = await modelOp({ action: 'status' })
          if (status === undefined) break
          setSemanticData(status)
          setModelJob(status.download ?? null)
          const state = status.download?.state
          if (state === 'done' || state === 'error') {
            if (state === 'error') setFailure(String(status.download?.error ?? 'download-failed'))
            setIndexVersion(current => current + 1)
            break
          }
        }
      }

      const prepareSemantic = async () => {
        setSemanticBusy(true)
        try {
          const prepared = await call('memory.model', { action: 'prepare' })
          if (prepared && prepared.ok === false) setFailure(String(prepared.error ?? 'prepare-failed'))
          setIndexVersion(current => current + 1)
          const refreshed = await call('memory.model', { action: 'status' })
          if (refreshed) setSemanticData(refreshed)
        } finally {
          setSemanticBusy(false)
        }
      }

      const switchRecallMode = async mode => {
        const next = await call('recall.save', { recall: { mode } })
        if (next) {
          setIndexData(next)
          setNotice(t('recallModeSaved'))
        }
      }

      const search = async () => {
        if (!vault) return
        const text = query.trim()
        if (text === '') {
          setResults(null)
          return
        }
        const found = await call('knowledge.search', { id: vault.id, query: text, limit: 25 })
        setResults(found?.entries ?? [])
      }

      const openEntry = async entryId => {
        if (!vault) return
        const entry = await call('knowledge.read', { id: vault.id, entry: entryId })
        if (!entry) return
        setEditor({
          id: entry.id,
          title: entry.title,
          tags: (entry.tags ?? []).join(', '),
          content: entry.content,
        })
      }

      const saveEntry = async () => {
        if (!vault || !editor) return
        if (editor.content.trim() === '') return
        const saved = await call('knowledge.save', {
          id: vault.id,
          entry: editor.id === '' ? undefined : editor.id,
          title: editor.title,
          tags: editor.tags,
          content: editor.content,
        })
        if (saved) {
          setEditor({ id: saved.entry, title: saved.title ?? editor.title, tags: editor.tags, content: editor.content })
          setKbVersion(value => value + 1)
          setNotice(t('noticeSaved'))
        }
      }

      const deleteEntry = async () => {
        if (!vault || !editor || editor.id === '') return
        if (!(await askConfirm(`${t('deleteEntry')} “${editor.title || editor.id}”?`))) return
        const removed = await call('knowledge.delete', { id: vault.id, entry: editor.id })
        if (removed) {
          setEditor(null)
          setKbVersion(value => value + 1)
        }
      }

      const saveDir = async () => {
        await call('settings.save', { knowledgeDir: dirDraft })
        setNotice(t('noticeSaved'))
      }

      const openDir = async target => {
        const opened = await call('fs.reveal', { target })
        if (opened === undefined) {
          setNotice(t('openFailed'))
          return
        }
        setNotice(t('noticeOpened'))
      }

      const dirRow = (name, value, target) =>
        h(
          'div',
          { className: 'am-dir-row' },
          h(
            'div',
            { className: 'am-dir-main' },
            h('span', { className: 'am-dir-name' }, name),
            h('span', { className: 'am-path' }, value || '—'),
          ),
          h(
            'button',
            {
              className: 'am-btn am-btn-sm',
              disabled: busy !== '' || !value,
              onClick: () => void openDir(target),
            },
            t('openDir'),
          ),
        )

      if (failure !== '' && data === null) {
        return h(
          'div',
          { className: 'am-root' },
          h(
            'div',
            { className: 'am-empty' },
            h('div', null, t('loadFailed')),
            h('div', { className: 'am-note-dim' }, failure),
            h('button', { className: 'am-btn am-btn-sm', onClick: () => void reload() }, t('retry')),
          ),
        )
      }

      if (data === null) {
        return h('div', { className: 'am-root' }, h('div', { className: 'am-empty' }, t('busy')))
      }

      const limit = data.memoryLimit
      const over = memoryDraft.length > limit
      const list = results ?? entries

      const sideHead = h(
        'div',
        { className: 'am-side-head' },
        h('span', { className: 'am-side-title' }, view === 'rooms' ? t('rooms') : t('agents')),
        roomEntry
          ? null
          : h(
              'button',
              {
                className: 'am-btn am-btn-sm',
                onClick: () => (view === 'rooms' ? setRoomCreating(value => !value) : setCreating(value => !value)),
              },
              `+ ${t('create')}`,
            ),
      )

      const viewTabs = roomEntry
        ? null
        : h(
            'div',
            { className: 'am-view-tabs' },
            h(
              'button',
              { className: `am-view-tab${view === 'agents' ? ' is-active' : ''}`, onClick: () => setView('agents') },
              t('agents'),
            ),
            h(
              'button',
              { className: `am-view-tab${view === 'rooms' ? ' is-active' : ''}`, onClick: () => setView('rooms') },
              t('rooms'),
            ),
          )

      const createCard =
        view === 'rooms'
          ? roomCreating
            ? h(
                'div',
                { className: 'am-card', style: { margin: '0 10px 10px' } },
                h(Field, { label: t('roomName') }, h('input', {
                  className: 'am-input',
                  value: roomName,
                  placeholder: t('roomNamePlaceholder'),
                  autoFocus: true,
                  onChange: event => setRoomName(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter') void createRoom()
                  },
                })),
                h(
                  'div',
                  { className: 'am-row am-row-end' },
                  h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setRoomCreating(false) }, t('cancel')),
                  h(
                    'button',
                    {
                      className: 'am-btn am-btn-sm am-btn-primary',
                      disabled: roomName.trim() === '',
                      onClick: () => void createRoom(),
                    },
                    t('confirm'),
                  ),
                ),
              )
            : null
          : creating
            ? h(
                'div',
                { className: 'am-card', style: { margin: '0 10px 10px' } },
                h(Field, { label: t('name') }, h('input', {
                  className: 'am-input',
                  value: draftName,
                  placeholder: t('namePlaceholder'),
                  autoFocus: true,
                  onChange: event => setDraftName(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter') void createVault()
                  },
                })),
                h(Field, { label: t('desc') }, h('input', {
                  className: 'am-input',
                  value: draftDesc,
                  placeholder: t('descPlaceholder'),
                  onChange: event => setDraftDesc(event.target.value),
                })),
                h(
                  'div',
                  { className: 'am-row am-row-end' },
                  h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setCreating(false) }, t('cancel')),
                  h(
                    'button',
                    {
                      className: 'am-btn am-btn-sm am-btn-primary',
                      disabled: draftName.trim() === '',
                      onClick: () => void createVault(),
                    },
                    t('confirm'),
                  ),
                ),
              )
            : null

      const activeProjects = teamProjects.filter(project => project.status === 'active')
      const sessionsOfAgent = id => boundAgents.find(group => group.agentId === id)?.sessions ?? []
      const vaultRow = item =>
        h(
          'button',
          {
            key: item.id,
            className: `am-vault${item.id === selectedId ? ' is-active' : ''}`,
            onClick: () => select(item.id),
          },
          h(
            'span',
            { className: 'am-vault-row' },
            h('span', { className: 'am-vault-name' }, item.name),
            item.id === data.activeVault ? h('span', { className: 'am-badge' }, t('active')) : null,
          ),
          h(
            'span',
            { className: 'am-vault-meta' },
            t('vaultMeta')
              .replace('{m}', String(item.memoryChars))
              .replace('{limit}', String(limit))
              .replace('{k}', String(item.knowledgeCount))
              .replace('{u}', String((data.bindings ?? []).filter(entry => entry.agentId === item.id).length)),
          ),
        )

      /** One team project as a collapsible block: ★ lead, members, their sessions. */
      const projectBlock = project => {
        const open = projectOpen[project.id] === true
        const members = [
          { id: project.lead, lead: true },
          ...(project.members ?? []).map(id => ({ id, lead: false })),
        ]
        const room = teamRooms.find(item => item.id === project.roomId)
        return h(
          'div',
          { key: project.id, className: 'am-project' },
          h(
            'button',
            {
              className: 'am-project-head',
              title: project.name,
              onClick: () => setProjectOpen(current => ({ ...current, [project.id]: !open })),
            },
            h('span', { className: 'am-project-caret' }, open ? '▾' : '▸'),
            h('span', { className: 'am-project-name' }, project.name),
            h('span', { className: 'am-project-meta' }, `${project.tasks.active}/${project.tasks.total}`),
          ),
          project.roomId === '' || room === undefined
            ? null
            : h(
                'button',
                {
                  className: 'am-project-room',
                  onClick: () => {
                    setView('rooms')
                    setRoomId(project.roomId)
                  },
                },
                `${t('teamRoom')}${t('labelSep')}${room.name}`,
              ),
          open
            ? members.map(member =>
                h(
                  'div',
                  { key: member.id, className: 'am-project-member' },
                  h(
                    'button',
                    {
                      className: `am-side-agent-row${member.id === selectedId ? ' is-selected' : ''}`,
                      onClick: () => select(member.id),
                    },
                    h('span', { className: 'am-star' }, member.lead ? '★' : '·'),
                    h('span', { className: 'am-side-agent-name' }, nameOfVault(member.id)),
                    h('span', { className: 'am-project-role' }, member.lead ? t('teamLead') : t('teamMembers')),
                  ),
                  sessionsOfAgent(member.id)
                    .slice(0, 3)
                    .map(session =>
                      h(
                        'button',
                        {
                          key: session.sessionId,
                          className: 'am-project-session',
                          title: session.title || session.sessionId,
                          onClick: () => openBoundSession(session.sessionId),
                        },
                        h('span', { className: 'am-project-session-title' }, session.title || session.sessionId),
                        session.running ? h('span', { className: 'am-project-session-dot' }) : null,
                      ),
                    ),
                ),
              )
            : null,
        )
      }

      const ungrouped = data.vaults.filter(item => teamOfAgent(item.id) === null)

      const sideList = h(
        'div',
        { className: 'am-vaults' },
        view === 'rooms'
          ? [
              rooms.length === 0
                ? h('p', { key: 'rooms-empty', className: 'am-note-dim', style: { padding: '8px 10px' } }, t('roomsEmpty'))
                : rooms.map(room =>
                    h(
                      'button',
                      {
                        key: room.id,
                        className: `am-vault${room.id === roomId ? ' is-active' : ''}`,
                        onClick: () => openRoom(room.id),
                      },
                      h('span', { className: 'am-vault-row' }, h('span', { className: 'am-vault-name' }, room.name)),
                      h(
                        'span',
                        { className: 'am-vault-meta' },
                        `${room.members.length} ${t('membersUnit')} · ${room.count} ${t('messagesUnit')}`,
                      ),
                    ),
                  ),
              roomEntry && !roomCreating
                ? h(
                    'button',
                    {
                      key: 'room-new',
                      className: 'am-room-new',
                      onClick: () => setRoomCreating(true),
                    },
                    `+ ${t('roomNew')}`,
                  )
                : null,
            ]
          : data.vaults.length === 0
            ? h('p', { className: 'am-note-dim', style: { padding: '8px 10px' } }, t('emptyList'))
            : [
                ...ungrouped.map(vaultRow),
                ...(activeProjects.length === 0
                  ? []
                  : [
                      h('div', { key: 'team-projects-head', className: 'am-side-label am-project-heading' }, t('teamProjects')),
                      ...activeProjects.map(projectBlock),
                    ]),
              ],
      )

      const side = h(
        'aside',
        { className: 'am-side' },
        sideHead,
        viewTabs,
        createCard,
        sideList,
        roomEntry
          ? null
          : h(
              'div',
              { className: 'am-side-foot' },
              h('span', { className: 'am-side-label' }, t('dirTitle')),
              h('span', { className: 'am-path' }, data.knowledgeDir),
            ),
      )

      let body
      if (vault === null) {
        body = h('div', { className: 'am-empty' }, t('emptyPick'))
      } else if (tab === 'memory') {
        body = h(
          'div',
          { className: 'am-split' },
          h('p', { className: 'am-note' }, t('memoryHint')),
          h('textarea', {
            className: `am-textarea${over ? ' is-over' : ''}`,
            value: memoryDraft,
            placeholder: t('memoryPlaceholder'),
            spellCheck: false,
            onChange: event => setMemoryDraft(event.target.value),
          }),
          h(
            'div',
            { className: 'am-row' },
            h('span', { className: `am-counter${over ? ' is-over' : ''}` }, `${memoryDraft.length} / ${limit} ${t('chars')}`),
            over ? h('span', { className: 'am-counter is-over' }, t('overLimit')) : null,
            h('span', { style: { flex: 1 } }),
            notice === t('noticeSaved') ? h('span', { className: 'am-toast' }, notice) : null,
            h(
              'button',
              {
                className: 'am-btn am-btn-primary',
                disabled: over || busy !== '' || memoryDraft.trim() === vault.memory.trim(),
                onClick: () => void saveMemory(),
              },
              t('save'),
            ),
          ),
          h('div', { className: 'am-divider' }),
          h(
            'p',
            { className: 'am-note-dim' },
            `${t('memoryMeta')} ${vault.memoryUpdatedAt ? ago(vault.memoryUpdatedAt, locale) : t('never')}`,
          ),
          h('div', { className: 'am-divider' }),
          h('span', { className: 'am-label' }, t('usageTitle')),
          usage.length === 0
            ? h('p', { className: 'am-note-dim' }, t('usageEmpty'))
            : h(
                'div',
                { className: 'am-list' },
                usage.map(item =>
                  h(
                    'div',
                    { key: item.sessionId, className: 'am-row' },
                    h('span', { className: 'am-tag' }, t('usageTag')),
                    h(
                      'span',
                      { className: 'am-usage-title', title: item.sessionId },
                      item.title || t('untitled'),
                    ),
                    h('span', { className: 'am-mono' }, item.sessionId.slice(0, 13)),
                    h('span', { style: { flex: 1 } }),
                    h(
                      'button',
                      {
                        className: 'am-btn am-btn-sm am-btn-ghost',
                        disabled: busy !== '',
                        onClick: () => void unbindSession(item.sessionId),
                      },
                      t('usageUnbind'),
                    ),
                  ),
                ),
              ),
        )
      } else if (tab === 'journal') {
        body = journalEditor
          ? h(
              'div',
              { className: 'am-split' },
              h(
                'div',
                { className: 'am-row' },
                h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setJournalEditor(null) }, `← ${t('back')}`),
                h('span', { style: { flex: 1 } }),
                journalEditor.id !== ''
                  ? h('button', { className: 'am-btn am-btn-sm am-btn-danger', onClick: () => void journalDelete() }, t('deleteEntry'))
                  : null,
              ),
              h(Field, { label: t('entryTitle') }, h('input', {
                className: 'am-input',
                value: journalEditor.title,
                onChange: event => setJournalEditor({ ...journalEditor, title: event.target.value }),
              })),
              h(Field, { label: t('entryBody') }, h('textarea', {
                className: 'am-textarea',
                style: { minHeight: 280 },
                readOnly: journalEditor.id !== '',
                value: journalEditor.text,
                onChange: event => setJournalEditor({ ...journalEditor, text: event.target.value }),
              })),
              journalEditor.id === ''
                ? h(
                    'div',
                    { className: 'am-row am-row-end' },
                    h(
                      'button',
                      {
                        className: 'am-btn am-btn-primary',
                        disabled: busy !== '' || journalEditor.text.trim() === '',
                        onClick: () => void journalSave(),
                      },
                      t('saveEntry'),
                    ),
                  )
                : h('p', { className: 'am-note-dim' }, t('journalReadOnly')),
            )
          : h(
              'div',
              { className: 'am-split' },
              h('p', { className: 'am-note' }, t('journalHint')),
              h(
                'div',
                { className: 'am-row' },
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'am-btn am-btn-sm am-btn-primary', onClick: () => journalNew() }, `+ ${t('newEntry')}`),
              ),
              journal.length === 0
                ? h('p', { className: 'am-note-dim' }, t('journalEmpty'))
                : h(
                    'div',
                    { className: 'am-list' },
                    journal.map(entry =>
                      h(
                        'button',
                        { key: entry.id, className: 'am-item', onClick: () => void journalOpen(entry.id) },
                        h('span', { className: 'am-item-title' }, entry.title || entry.id),
                        entry.preview ? h('span', { className: 'am-item-snippet' }, entry.preview) : null,
                        h(
                          'span',
                          { className: 'am-item-meta' },
                          h('span', { className: 'am-mono' }, entry.id),
                          h('span', null, ago(entry.at, locale)),
                        ),
                      ),
                    ),
                  ),
            )
      } else if (tab === 'sessions') {
        body = h(
          'div',
          { className: 'am-split' },
          h('p', { className: 'am-note' }, t('sessionsHint')),
          h('p', { className: 'am-note-dim' }, `${t('sessionsAgent')}: ${vault?.name ?? ''}`),
          h(
            'div',
            { className: 'am-card' },
            h(
              Field,
              { label: t('sessionsWorkspace') },
              h(
                'div',
                { className: 'am-row' },
                h(
                  'select',
                  {
                    className: 'am-input',
                    style: { flex: '1 1 200px', width: 'auto' },
                    value: sessionsWorkspace,
                    disabled: busy !== '' || (sessionsInfo.workspaces ?? []).length === 0,
                    onChange: event => {
                      const next = event.target.value
                      setSessionsWorkspace(next)
                      if (data?.capabilities?.sessions === true) void switchWorkspace(next)
                    },
                  },
                  (sessionsInfo.workspaces ?? []).map(item =>
                    h('option', { key: item.id, value: item.id }, item.title || item.path),
                  ),
                ),
                h(
                  'button',
                  {
                    className: 'am-btn am-btn-sm am-btn-primary',
                    disabled: busy !== '' || sessionsWorkspace === '',
                    onClick: () => void newBoundSession(),
                  },
                  t('sessionsNew'),
                ),
              ),
            ),
          ),
          h('span', { className: 'am-label' }, t('sessionsTitle')),
          (sessionsInfo.sessions ?? []).length === 0
            ? h('p', { className: 'am-note-dim' }, t('sessionsEmpty'))
            : h(
                'div',
                { className: 'am-list' },
                sessionsInfo.sessions.map(session => {
                  const level = session.archive === 'strong' ? 'strong' : session.archive === 'weak' ? 'weak' : ''
                  const canArchive = data?.capabilities?.archive === true
                  return h(
                    'div',
                    { key: session.sessionId, className: `am-card${level === 'strong' ? ' is-strong' : ''}` },
                    h(
                      'div',
                      { className: 'am-row' },
                      h('span', { className: 'am-usage-title' }, session.title || t('untitled')),
                      h('span', { className: 'am-tag' }, session.workspaceTitle || t('sessionsNoWorkspace')),
                      session.running ? h('span', { className: 'am-tag' }, t('running')) : null,
                      level !== ''
                        ? h(
                            'span',
                            { className: 'am-tag', title: t(level === 'weak' ? 'archiveWeakHint' : 'archiveStrongHint') },
                            t(level === 'weak' ? 'archiveWeak' : 'archiveStrong'),
                          )
                        : null,
                      h('span', { style: { flex: 1 } }),
                      level !== 'strong'
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm am-btn-primary',
                              disabled: busy !== '',
                              onClick: () => openBoundSession(session.sessionId),
                            },
                            t('sessionsOpen'),
                          )
                        : null,
                      canArchive && level === 'strong'
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm',
                              disabled: busy !== '',
                              onClick: () => void setArchive(session.sessionId, 'weak'),
                            },
                            t('archiveToWeak'),
                          )
                        : null,
                      canArchive && level === 'weak'
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm am-btn-ghost',
                              disabled: busy !== '',
                              onClick: () => void setArchive(session.sessionId, ''),
                            },
                            t('archiveCancel'),
                          )
                        : null,
                      canArchive && level === 'weak'
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm am-btn-ghost',
                              disabled: busy !== '',
                              onClick: () => void setArchive(session.sessionId, 'strong'),
                            },
                            t('archiveToStrong'),
                          )
                        : null,
                      canArchive && level === ''
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm am-btn-ghost',
                              title: t('archiveDoHint'),
                              disabled: busy !== '',
                              onClick: () => void setArchive(session.sessionId, 'weak'),
                            },
                            t('archiveDo'),
                          )
                        : null,
                      level === ''
                        ? h(
                            'button',
                            {
                              className: 'am-btn am-btn-sm am-btn-ghost',
                              disabled: busy !== '',
                              onClick: () => void unbindBoundSession(session.sessionId),
                            },
                            t('usageUnbind'),
                          )
                        : null,
                    ),
                    h(
                      'div',
                      { className: 'am-row' },
                      h('span', { className: 'am-mono' }, session.sessionId.slice(0, 13)),
                      session.updatedAt ? h('span', { className: 'am-note-dim' }, ago(session.updatedAt, locale)) : null,
                      session.visible === false && session.archive === ''
                        ? h('span', { className: 'am-note-dim' }, t('sessionsGone'))
                        : null,
                    ),
                  )
                }),
              ),
        )
      } else if (tab === 'recall') {
        const sourceLabel = src => t(`recallSrc${src.charAt(0).toUpperCase()}${src.slice(1)}`)
        body = h(
          'div',
          { className: 'am-split' },
          h(
            'div',
            { className: 'am-row' },
            h('span', { className: 'am-label' }, t('recall')),
            h(
              'select',
              {
                className: 'am-input',
                style: { width: 170 },
                title: t('recallAgentHint'),
                value: selectedId,
                onChange: event => setSelectedId(event.target.value),
              },
              (data?.vaults ?? []).map(item => h('option', { key: item.id, value: item.id }, item.name)),
            ),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => void rebuildIndex() },
              t('recallRebuild'),
            ),
          ),
          h('p', { className: 'am-note' }, t('recallHint')),
          h(
            'div',
            { className: 'am-row' },
            h('input', {
              className: 'am-input',
              style: { flex: 1, minWidth: 200 },
              value: recallQuery,
              placeholder: t('recallPlaceholder'),
              onChange: event => setRecallQuery(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter') void runRecall(vault?.id)
              },
            }),
            h(
              'button',
              {
                className: 'am-btn am-btn-sm am-btn-primary',
                disabled: busy !== '' || recallQuery.trim() === '',
                onClick: () => void runRecall(vault?.id),
              },
              t('recallSearch'),
            ),
            recallData === null
              ? null
              : h(
                  'button',
                  {
                    className: 'am-btn am-btn-sm am-btn-ghost',
                    onClick: () => {
                      setRecallQuery('')
                      setRecallData(null)
                      setRecallDetail(null)
                    },
                  },
                  t('recallClear'),
                ),
          ),
          h(
            'div',
            { className: 'am-row' },
            h(
              'select',
              {
                className: 'am-input',
                style: { width: 150 },
                value: recallSource,
                onChange: event => setRecallSource(event.target.value),
              },
              h('option', { value: '' }, t('recallAll')),
              h('option', { value: 'journal' }, t('recallSrcJournal')),
              h('option', { value: 'log' }, t('recallSrcLog')),
              h('option', { value: 'knowledge' }, t('recallSrcKnowledge')),
              h('option', { value: 'session' }, t('recallSrcSession')),
            ),
            h('input', {
              className: 'am-input',
              style: { width: 170 },
              type: 'date',
              value: recallSince,
              onChange: event => setRecallSince(event.target.value),
            }),
            h('span', { className: 'am-note-dim' }, t('recallSince')),
            h('span', { style: { flex: 1 } }),
            recallData === null
              ? null
              : h('span', { className: 'am-note-dim' }, `${recallData.total} ${t('recallUnit')}`),
          ),
          indexData === null
            ? null
            : h(
                'div',
                { className: 'am-card' },
                h(
                  'div',
                  { className: 'am-row' },
                  h('span', { className: 'am-label' }, t('recallIndex')),
                  h(
                    'span',
                    { className: 'am-note-dim' },
                    indexData.builtAt === '' ? '—' : `${t('recallBuilt')} ${ago(indexData.builtAt, locale)}`,
                  ),
                  h('span', { style: { flex: 1 } }),
                  h('span', { className: 'am-note-dim' }, `${indexData.total ?? 0} ${t('recallIndexTotal')}`),
                ),
                h(
                  'div',
                  { className: 'am-note-dim' },
                  Object.entries(indexData.sources ?? {})
                    .map(([key, count]) => `${key} ${count}`)
                    .join(' · ') || t('recallEmpty'),
                ),
              ),
          h(
            'div',
            { className: 'am-card' },
            h(
              'div',
              { className: 'am-row' },
              h('span', { className: 'am-label' }, t('recallSemantic')),
              h(
                'span',
                { className: 'am-note-dim' },
                semanticData === null
                  ? '—'
                  : semanticData.available
                    ? [t('recallSemanticReady'), semanticData.model, semanticData.dim ? `${semanticData.dim}d` : '']
                        .filter(Boolean)
                        .join(' · ')
                    : t('recallSemanticMissing'),
              ),
              h('span', { style: { flex: 1 } }),
              h(
                'span',
                { className: 'am-note-dim' },
                semanticData === null
                  ? ''
                  : semanticData.present
                    ? `${semanticData.count ?? 0} ${t('recallSemanticCount')}`
                    : t('recallSemanticNone'),
              ),
            ),
            semanticData && semanticData.builtAt
              ? h('div', { className: 'am-note-dim' }, `${t('recallBuilt')} ${ago(semanticData.builtAt, locale)}`)
              : null,
            semanticData && semanticData.available === false
              ? h(
                  'div',
                  { className: 'am-note' },
                  semanticData.reason === 'runtime-missing'
                    ? t('recallRuntimeMissing')
                    : `${t('recallSemanticHint')}: ${semanticData.error || semanticData.embedderError || 'model-missing'}`,
                )
              : null,
            semanticData && semanticData.available === false
              ? h(
                  'div',
                  { className: 'am-note-dim', style: { wordBreak: 'break-all' } },
                  semanticData.error || '',
                )
              : null,
            semanticData && semanticData.available === false
              ? h(
                  'div',
                  { className: 'am-row' },
                  h(
                    'button',
                    {
                      className: 'am-btn am-btn-sm am-btn-primary',
                      disabled: semanticBusy || modelJob?.state === 'running',
                      onClick: () => void downloadModel(),
                    },
                    modelJob?.state === 'running' ? t('recallModelDownloading') : t('recallModelDownload'),
                  ),
                  modelJob?.current
                    ? h('span', { className: 'am-note-dim' }, `${modelJob.current} · ${t('recallModelProgress')} ${modelJob.files?.length ?? 0}`)
                    : null,
                  modelJob?.state === 'error' ? h('span', { className: 'am-note-dim' }, modelJob.error) : null,
                )
              : null,
            semanticData && semanticData.available && semanticData.present === false
              ? h('div', { className: 'am-note-dim' }, t('recallSemanticEmpty'))
              : null,
            h(
              'div',
              { className: 'am-row' },
              h('span', { className: 'am-label' }, t('recallMode')),
              ...['hybrid', 'fallback', 'lexical'].map(mode =>
                h(
                  'button',
                  {
                    key: mode,
                    className: `am-btn am-btn-sm${(indexData?.mode ?? 'hybrid') === mode ? '' : ' am-btn-ghost'}`,
                    disabled: busy !== '' || semanticBusy,
                    onClick: () => void switchRecallMode(mode),
                  },
                  t(mode === 'hybrid' ? 'recallModeHybrid' : mode === 'fallback' ? 'recallModeFallback' : 'recallModeLexical'),
                ),
              ),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  className: 'am-btn am-btn-sm',
                  disabled: busy !== '' || semanticBusy || !semanticData?.available,
                  onClick: () => void prepareSemantic(),
                },
                semanticBusy
                  ? t('recallSemanticBusy')
                  : semanticData?.present
                    ? t('recallSemanticSync')
                    : t('recallSemanticPrepare'),
              ),
            ),
            h('div', { className: 'am-note-dim' }, t('recallModeHint')),
          ),
          h(
            'div',
            { className: 'am-card' },
            h(
                Switch,
                {
                  checked: indexData?.settings?.sessions === true,
                  label: t('recallSessionOriginals'),
                  hint: t('recallSessionOriginalsHint'),
                  disabled: busy !== '',
                  onChange: checked => void toggleSessions(checked),
                },
              ),
              h(
              'div',
              { className: 'am-row' },
              h('span', { className: 'am-label' }, t('recallTuning')),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => void saveTuning() },
                t('recallTuningSave'),
              ),
            ),
            h(
              'div',
              { className: 'am-row' },
              h('span', { className: 'am-note-dim' }, t('recallHeat')),
              h('input', {
                className: 'am-input am-input-sm',
                type: 'number',
                min: '0',
                max: '0.5',
                step: '0.05',
                value: tuning.heat,
                onChange: event => setTuningDraft({ ...tuning, heat: event.target.value }),
              }),
              h('span', { className: 'am-note-dim' }, t('recallDedupe')),
              h('input', {
                className: 'am-input am-input-sm',
                type: 'number',
                min: '0',
                max: '1',
                step: '0.05',
                value: tuning.dedupe,
                onChange: event => setTuningDraft({ ...tuning, dedupe: event.target.value }),
              }),
              h('span', { className: 'am-note-dim' }, t('recallMmr')),
              h('input', {
                className: 'am-input am-input-sm',
                type: 'number',
                min: '0',
                max: '1',
                step: '0.05',
                value: tuning.mmr,
                onChange: event => setTuningDraft({ ...tuning, mmr: event.target.value }),
              }),
            ),
            h('div', { className: 'am-note-dim' }, t('recallTuningHint')),
          ),
          h(
            'div',
            { className: 'am-card' },
            h(
              'div',
              { className: 'am-row' },
              h('span', { className: 'am-label' }, t('recallAliases')),
              h('span', { style: { flex: 1 } }),
              h('span', { className: 'am-note-dim' }, t('recallAliasesHint')),
            ),
            h(
              'div',
              { className: 'am-alias-list' },
              aliasData === null || Object.keys(aliasData).length === 0
                ? h('div', { className: 'am-note-dim' }, t('recallAliasEmpty'))
                : Object.entries(aliasData).map(([key, targets]) =>
                    h(
                      'div',
                      { key, className: 'am-alias-row' },
                      h('span', { className: 'am-alias-key' }, key),
                      h('span', { className: 'am-alias-targets' }, targets.join(' · ')),
                      h(
                        'button',
                        { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => void deleteAlias(key) },
                        t('recallAliasDelete'),
                      ),
                    ),
                  ),
            ),
            h(
              'div',
              { className: 'am-row' },
              h('input', {
                className: 'am-input',
                placeholder: t('recallAliasKey'),
                value: aliasKey,
                onChange: event => setAliasKey(event.target.value),
              }),
              h('input', {
                className: 'am-input',
                placeholder: t('recallAliasTargets'),
                value: aliasTargets,
                onChange: event => setAliasTargets(event.target.value),
              }),
              h(
                'button',
                {
                  className: 'am-btn am-btn-sm',
                  disabled: busy !== '' || aliasKey.trim() === '',
                  onClick: () => void saveAlias(),
                },
                t('recallAliasSave'),
              ),
            ),
          ),
          sessionList === null || sessionList.length === 0
            ? null
            : h(
                'div',
                { className: 'am-card' },
                h(
                  'div',
                  { className: 'am-row' },
                  h('span', { className: 'am-label' }, t('recallSessions')),
                  h('span', { style: { flex: 1 } }),
                  h(
                    'span',
                    { className: 'am-note-dim' },
                    `${sessionList.filter(item => item.included).length}/${sessionList.length} ${t('recallUnit')}`,
                  ),
                ),
                h('div', { className: 'am-note-dim' }, t('recallSessionsHint')),
                h(
                  'div',
                  { className: 'am-session-list' },
                  sessionList.map(item =>
                    h(
                      'label',
                      { key: item.sessionId, className: 'am-session-row' },
                      h('input', {
                        type: 'checkbox',
                        checked: item.included,
                        onChange: event => void toggleSession(item.sessionId, event.target.checked),
                      }),
                      h('span', { className: 'am-session-title' }, item.title || item.sessionId),
                      h('span', { className: 'am-note-dim' }, `${ago(item.at, locale)} · ${item.chars}`),
                    ),
                  ),
                ),
              ),
          recallData === null
            ? h('p', { className: 'am-note-dim' }, t('recallEmpty'))
            : recallData.results.length === 0
              ? h('p', { className: 'am-note-dim' }, t('recallNoResult'))
              : h(
                  'div',
                  { className: 'am-list' },
                  recallData.results.map(hit =>
                    h(
                      'div',
                      { key: `${hit.src}:${hit.id}`, className: 'am-recall-hit' },
                      h(
                        'button',
                        { className: 'am-item', onClick: () => void openRecallHit(hit) },
                        h(
                          'span',
                          { className: 'am-item-title' },
                          hit.title || hit.id,
                          h('span', { className: 'am-tag' }, sourceLabel(hit.src)),
                          hit.via === 'lexical'
                            ? null
                            : h(
                                'span',
                                { className: 'am-tag' },
                                t(`recallVia${hit.via.charAt(0).toUpperCase()}${hit.via.slice(1)}`),
                              ),
                        ),
                        h('span', { className: 'am-item-snippet' }, hit.preview || '—'),
                        hit.hit === undefined
                          ? null
                          : h(
                              'span',
                              { className: 'am-item-hit' },
                              `${t('recallHit')} #${hit.hit.seq} · ${hit.hit.role === 'user' ? t('recallRoleUser') : t('recallRoleAssistant')} · ${hit.hit.text}`,
                            ),
                        h(
                          'span',
                          { className: 'am-item-meta' },
                          `${ago(hit.at, locale)} · ${t('recallScore')} ${hit.score}`,
                        ),
                      ),
                      recallDetail !== null && recallDetail.id === hit.id && recallDetail.src === hit.src
                        ? h(
                            'div',
                            { className: 'am-recall-detail' },
                            recallDetail.why === null || recallDetail.why === undefined
                              ? null
                              : h('div', { className: 'am-note-dim' }, `${t('recallWhy')} ${recallDetail.why.hub} · ${recallDetail.why.edge} ${recallDetail.why.weight}`),
                            recallDetail.sessionId
                              ? h(
                                  'button',
                                  {
                                    className: 'am-btn am-btn-sm am-btn-ghost',
                                    onClick: () => void goToSession(recallDetail.sessionId),
                                  },
                                  t('recallGoSession'),
                                )
                              : null,
                            recallDetail.hit === null || recallDetail.hit === undefined
                              ? null
                              : h(
                                  'div',
                                  { className: 'am-note-dim' },
                                  `${t('recallHit')} #${recallDetail.hit.seq} · ${recallDetail.hit.role === 'user' ? t('recallRoleUser') : t('recallRoleAssistant')}${recallDetail.hit.at ? ` · ${ago(recallDetail.hit.at, locale)}` : ''}`,
                                ),
                            recallDetail.message === null || recallDetail.message === undefined
                              ? null
                              : h(
                                  'button',
                                  {
                                    className: 'am-btn am-btn-sm am-btn-ghost',
                                    onClick: async () => {
                                      const done = await copyText(recallDetail.message.text)
                                      setNotice(done ? t('recallCopied') : t('recallCopyFail'))
                                    },
                                  },
                                  t('recallCopy'),
                                ),
                            (recallDetail.message !== null && recallDetail.message !== undefined
                              ? recallDetail.message.text
                              : recallDetail.text) || '—',
                          )
                        : null,
                    ),
                  ),
                ),
          h('p', { className: 'am-note-dim' }, t('recallExpandSoon')),
        )
      } else if (tab === 'knowledge') {
        body = editor
          ? h(
              'div',
              { className: 'am-split' },
              h(
                'div',
                { className: 'am-row' },
                h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setEditor(null) }, `← ${t('back')}`),
                h('span', { style: { flex: 1 } }),
                editor.id !== ''
                  ? h('button', { className: 'am-btn am-btn-sm am-btn-danger', onClick: () => void deleteEntry() }, t('deleteEntry'))
                  : null,
              ),
              h(Field, { label: t('entryTitle') }, h('input', {
                className: 'am-input',
                value: editor.title,
                onChange: event => setEditor({ ...editor, title: event.target.value }),
              })),
              h(Field, { label: t('entryTags') }, h('input', {
                className: 'am-input',
                value: editor.tags,
                placeholder: 'path, build, windows',
                onChange: event => setEditor({ ...editor, tags: event.target.value }),
              })),
              h(Field, { label: t('entryBody') }, h('textarea', {
                className: 'am-textarea',
                style: { minHeight: 300 },
                value: editor.content,
                onChange: event => setEditor({ ...editor, content: event.target.value }),
              })),
              h(
                'div',
                { className: 'am-row am-row-end' },
                h(
                  'button',
                  {
                    className: 'am-btn am-btn-primary',
                    disabled: busy !== '' || editor.content.trim() === '',
                    onClick: () => void saveEntry(),
                  },
                  t('saveEntry'),
                ),
              ),
            )
          : h(
              'div',
              { className: 'am-split' },
              h(
                'div',
                { className: 'am-row' },
                h('span', { className: 'am-label' }, t('kbTitle')),
                h('span', { className: 'am-badge' }, t('shared')),
                h('span', { className: 'am-note-dim' }, `${data.knowledgeCount ?? list.length} ${t('entryCount')}`),
              ),
              h('p', { className: 'am-note' }, t('kbHint')),
              h(
                'div',
                { className: 'am-row' },
                h('input', {
                  className: 'am-input',
                  style: { flex: 1, minWidth: 180 },
                  value: query,
                  placeholder: t('searchPlaceholder'),
                  onChange: event => setQuery(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter') void search()
                  },
                }),
                h(
                  'button',
                  { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => void search() },
                  t('search'),
                ),
                results === null
                  ? null
                  : h(
                      'button',
                      {
                        className: 'am-btn am-btn-sm am-btn-ghost',
                        onClick: () => {
                          setQuery('')
                          setResults(null)
                        },
                      },
                      t('clear'),
                    ),
                h('span', { style: { flex: 1 } }),
                h(
                  'button',
                  {
                    className: 'am-btn am-btn-sm am-btn-primary',
                    onClick: () => setEditor({ id: '', title: '', tags: '', content: '' }),
                  },
                  `+ ${t('newEntry')}`,
                ),
              ),
              list.length === 0
                ? h(
                    'p',
                    { className: 'am-note-dim' },
                    results === null ? t('kbEmpty') : t('noResult'),
                  )
                : h(
                    'div',
                    { className: 'am-list' },
                    list.map(entry =>
                      h(
                        'button',
                        { key: entry.id, className: 'am-item', onClick: () => void openEntry(entry.id) },
                        h(
                          'span',
                          { className: 'am-item-title' },
                          entry.title || entry.id,
                          (entry.tags ?? []).map(tag => h('span', { key: tag, className: 'am-tag' }, tag)),
                        ),
                        entry.snippet ? h('span', { className: 'am-item-snippet' }, entry.snippet) : null,
                        h(
                          'span',
                          { className: 'am-item-meta' },
                          entry.agent
                            ? h('span', { className: 'am-tag' }, `${t('contributor')} ${entry.agent}`)
                            : null,
                          h('span', { className: 'am-mono' }, entry.id),
                          entry.updated ? h('span', null, `${t('updatedAt')} ${ago(entry.updated, locale)}`) : null,
                        ),
                      ),
                    ),
                  ),
            )
      } else if (tab === 'team') {
        body = h(TeamPage, { t, call, busy, locale, askConfirm })
      } else {
        body = h(
          'div',
          { className: 'am-split' },
          h(
            'div',
            { className: 'am-card' },
            h('span', { className: 'am-label' }, t('dirTitle')),
            h('p', { className: 'am-note' }, t('dirHint')),
            h('div', { className: 'am-path' }, `${t('dirDefault')}: ${data.knowledgeDir}`),
            h('input', {
              className: 'am-input',
              value: dirDraft,
              placeholder: t('dirPlaceholder'),
              onChange: event => setDirDraft(event.target.value),
            }),
            h(
              'div',
              { className: 'am-row am-row-end' },
              h(
                'button',
                { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => void saveDir() },
                t('dirSave'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'am-card' },
            h('span', { className: 'am-label' }, t('dirsTitle')),
            h('p', { className: 'am-note' }, t('dirsHint')),
            dirRow(t('dirMemory'), data.root, 'root'),
            dirRow(t('dirTitle'), data.knowledgeDir, 'knowledge'),
            dirRow(t('dirPlugin'), data.pluginDir, 'plugin'),
          ),
          h(
            'div',
            { className: 'am-card' },
            h(Switch, {
              checked: data.hideBoundSessions !== false,
              label: t('hideBound'),
              hint: t('hideBoundHint'),
              disabled: busy !== '',
              onChange: checked => void saveHideBound(checked),
            }),
            h('div', { style: { height: 12 } }),
            h(Switch, {
              checked: data.transcripts !== false,
              label: t('transcripts'),
              hint: t('transcriptsHint'),
              disabled: busy !== '',
              onChange: checked => void saveTranscripts(checked),
            }),
          ),
          h(
            'div',
            { className: 'am-card' },
            h(Switch, {
              checked: data.sleep?.enabled === true,
              label: t('sleepTitle'),
              hint: t('sleepHint'),
              disabled: busy !== '',
              onChange: checked => void saveSleep({ enabled: checked }),
            }),
            h('div', { style: { height: 12 } }),
            h(
              Field,
              { label: t('sleepThreshold') },
              h('input', {
                className: 'am-input',
                type: 'number',
                min: '1000',
                step: '10000',
                value: sleepDraft === '' ? String(data.sleep?.triggerTokens ?? 400000) : sleepDraft,
                disabled: busy !== '',
                onChange: event => setSleepDraft(event.target.value),
                onBlur: () => {
                  if (sleepDraft !== '' && Number(sleepDraft) > 0) void saveSleep({ triggerTokens: Number(sleepDraft) })
                  setSleepDraft('')
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                },
              }),
            ),
            h('p', { className: 'am-note-dim' }, t('sleepThresholdHint')),
            h(
              Field,
              { label: t('sleepChunk') },
              h('input', {
                className: 'am-input',
                type: 'number',
                min: '2000',
                step: '5000',
                value: sleepChunkDraft === '' ? String(data.sleep?.chunkTokens ?? 60000) : sleepChunkDraft,
                disabled: busy !== '',
                onChange: event => setSleepChunkDraft(event.target.value),
                onBlur: () => {
                  if (sleepChunkDraft !== '' && Number(sleepChunkDraft) >= 2000) void saveSleep({ chunkTokens: Number(sleepChunkDraft) })
                  setSleepChunkDraft('')
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                },
              }),
            ),
            h('p', { className: 'am-note-dim' }, t('sleepChunkHint')),
            h(Switch, {
              checked: data.sleep?.foldEveryTurn === true,
              label: t('sleepEveryTurn'),
              hint: t('sleepEveryTurnHint'),
              disabled: busy !== '',
              onChange: checked => void saveFoldEveryTurn(checked),
            }),
            h(
              Field,
              { label: t('sleepKeepUnder') },
              h('input', {
                className: 'am-input',
                type: 'number',
                min: '0',
                step: '10000',
                value: sleepUnderDraft === '' ? String(data.sleep?.keepUnder ?? 0) : sleepUnderDraft,
                disabled: busy !== '',
                onChange: event => setSleepUnderDraft(event.target.value),
                onBlur: () => {
                  const next = Number(sleepUnderDraft)
                  if (sleepUnderDraft !== '' && Number.isFinite(next) && next >= 0) void saveSleep({ keepUnder: next })
                  setSleepUnderDraft('')
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                },
              }),
            ),
            h('p', { className: 'am-note-dim' }, t('sleepKeepUnderHint')),
            h(
              Field,
              { label: t('sleepMinSaved') },
              h('input', {
                className: 'am-input',
                type: 'number',
                min: '0',
                step: '10000',
                value: sleepMinSavedDraft === '' ? String(data.sleep?.minSavedTokens ?? 3000) : sleepMinSavedDraft,
                disabled: busy !== '',
                onChange: event => setSleepMinSavedDraft(event.target.value),
                onBlur: () => {
                  const next = Number(sleepMinSavedDraft)
                  if (sleepMinSavedDraft !== '' && Number.isFinite(next) && next >= 0) void saveSleep({ minSavedTokens: next })
                  setSleepMinSavedDraft('')
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                },
              }),
            ),
            h('p', { className: 'am-note-dim' }, t('sleepMinSavedHint')),
            data.sleep
              ? h(
                  'p',
                  { className: 'am-note-dim' },
                  `${t('sleepStats')}: ${Number(data.sleep?.attempts ?? 0)} / ${Number(data.sleep?.savedTokens ?? 0)}`,
                )
              : null,
            data.sleep?.alert
              ? h(
                  'p',
                  { className: 'am-error' },
                  `${t('sleepFailing')} ${Number(data.sleep.alert.count)} × — ${String(data.sleep.alert.error ?? '')}`,
                )
              : null,
            h(
              'div',
              { className: 'am-row' },
              h(
                'button',
                {
                  className: 'am-btn am-btn-sm',
                  disabled: busy !== '',
                  onClick: async () => {
                    setBusy('sleep-probe')
                    const probed = await call('sleep.probe', {})
                    setBusy('')
                    const list = Array.isArray(probed?.probes) ? probed.probes : []
                    const folded = list.filter(item => item.attempted === true).length
                    const idle = list.filter(item => item.attempted !== true).length
                    setNotice(`${t('sleepProbeDone')} ${folded} / ${idle}`)
                  },
                },
                t('sleepProbe'),
              ),
            ),
            h('p', { className: 'am-note-dim' }, t('sleepProbeHint')),
          ),
          h(
            'div',
            { className: 'am-card am-danger-card' },
            h('span', { className: 'am-label' }, t('danger')),
            h('p', { className: 'am-note-dim' }, t('deleteVaultHint')),
            h(
              'div',
              { className: 'am-row am-row-end' },
              h(
                'button',
                { className: 'am-btn am-btn-sm am-btn-danger', disabled: busy !== '', onClick: () => void deleteVault() },
                t('deleteVault'),
              ),
            ),
          ),
        )
      }

      const main = h(
        'section',
        { className: 'am-main' },
          h(
            'header',
            { className: 'am-head' },
            h(
              'div',
              { className: 'am-head-main' },
              h('h2', { className: 'am-head-name' }, vault ? vault.name : t('title')),
              h('p', { className: 'am-head-sub' }, vault && vault.description ? vault.description : t('subtitle')),
              vault !== null && teamLineOfAgent(vault.id) !== ''
                ? h('p', { className: 'am-head-sub' }, teamLineOfAgent(vault.id))
                : null,
            ),
            vault
              ? h(
                  'div',
                  { className: 'am-head-actions' },
                  teamOfAgent(vault.id) === null
                    ? null
                    : h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setTab('team') }, t('team')),
                  h(Switch, {
                    checked: vault.id === data.activeVault,
                    label: t('inherit'),
                    hint: t('inheritHint'),
                    disabled: busy !== '',
                    onChange: checked => void toggleInherit(checked),
                  }),
                )
              : null,
          ),
          vault !== null && teamOfAgent(vault.id) !== null
            ? h(
                'div',
                { className: 'am-card', style: { margin: '0 26px 10px' } },
                h(
                  'div',
                  { className: 'am-row' },
                  h('span', { className: 'am-label' }, `${t('team')}${t('labelSep')}${teamOfAgent(vault.id).name}`),
                  h('span', { className: 'am-note-dim' }, teamOfAgent(vault.id).lead === vault.id ? t('teamLead') : t('teamMembers')),
                  h('span', { style: { flex: 1 } }),
                  h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setTab('team') }, t('team')),
                ),
                h(
                  'div',
                  { className: 'am-row' },
                  [
                    { id: teamOfAgent(vault.id).lead, role: t('teamLead') },
                    ...(teamOfAgent(vault.id).members ?? []).map(id => ({ id, role: t('teamMembers') })),
                  ].map(item =>
                    h(
                      'span',
                      {
                        key: item.id,
                        className: 'am-tag',
                        style: item.id === vault.id ? { borderColor: 'var(--dsw-alias-state-business-primary)' } : undefined,
                      },
                      `${nameOfVault(item.id)} · ${item.role}`,
                    ),
                  ),
                ),
              )
            : null,
          vault
            ? h(
                'nav',
                { className: 'am-tabs' },
                ['memory', 'recall', 'sessions', 'knowledge', 'journal', 'team', 'settings']
                  .filter(key => key !== 'sessions' || data?.capabilities?.sessions === true)
                  .map(key =>
                  h(
                    'button',
                    {
                      key,
                      className: `am-tab${tab === key ? ' is-active' : ''}`,
                      onClick: () => {
                        setTab(key)
                        if (key !== 'knowledge') {
                          setEditor(null)
                          setResults(null)
                        }
                      },
                    },
                    key === 'sessions' ? t('sessionsTab') : key === 'team' ? t('team') : t(key),
                  ),
                ),
              )
            : null,
          failure !== '' && data !== null ? h('div', { style: { padding: '0 26px' } }, h('p', { className: 'am-error' }, failure)) : null,
          h('div', { className: 'am-body' }, body),
      )

      const boundTeam =
        roomData === null
          ? null
          : teamProjects.find(item => item.roomId === roomData.room.id && item.status === 'active') ?? null
      // Team lead of the open room: derived from the active project, never
      // stored on the room. Unbound rooms (and non-team rooms) get ''.
      const roomLeadId = roomData === null ? '' : roomLeadOf(teamProjects, roomData.room.id)
      const agentNameOf = id => (data?.vaults ?? []).find(item => item.id === id)?.name ?? id
      const zhUi = String(locale ?? '').toLowerCase().startsWith('zh')
      const joinNames = list => list.join(zhUi ? '、' : ', ')

      /** One transcript message: sender avatar, name, optional role chip, time,
          bubble and dispatch badges. `kind` picks the me / agent / other look. */
      const roomMessageNode = message => {
        const from = message.from ?? {}
        const name = String(from.name || from.id || '?')
        const kind = from.kind === 'user' ? 'self' : from.kind === 'agent' ? 'agent' : 'other'
        const role = kind === 'self' ? '' : kind === 'agent' ? t('roomSenderAgent') : t('roomSenderOther')
        const stamp = Date.parse(message.at)
        const title = Number.isNaN(stamp) ? undefined : new Date(stamp).toLocaleString(zhUi ? 'zh-CN' : 'en-US')
        const dispatched = Array.isArray(message.dispatched) ? message.dispatched.map(agentNameOf) : []
        const failed = Array.isArray(message.dispatchFailed) ? message.dispatchFailed.map(agentNameOf) : []
        return h(
          'article',
          { key: message.id, className: `am-msg is-${kind}` },
          h('span', { className: 'am-msg-avatar', 'aria-hidden': 'true' }, initialOf(name)),
          h(
            'div',
            { className: 'am-msg-body' },
            h(
              'div',
              { className: 'am-msg-head' },
              h('span', { className: 'am-msg-from' }, name),
              from.kind === 'agent' && from.id === roomLeadId
                ? h('span', { className: 'am-room-lead', title: t('roomLead') }, t('roomLead'))
                : null,
              role === '' ? null : h('span', { className: `am-msg-role is-${kind}` }, role),
              h('time', { className: 'am-msg-time', dateTime: message.at, title }, ago(message.at, locale)),
            ),
            h('div', { className: 'am-msg-bubble' }, h('div', { className: 'am-msg-text' }, message.text)),
            dispatched.length === 0 && failed.length === 0
              ? null
              : h(
                  'div',
                  { className: 'am-msg-badges' },
                  dispatched.length === 0
                    ? null
                    : h('span', { className: 'am-msg-badge is-ok' }, `✓ ${t('roomDispatched')} → ${joinNames(dispatched)}`),
                  failed.length === 0
                    ? null
                    : h('span', { className: 'am-msg-badge is-fail' }, `✕ ${t('roomDispatchFailed')} ← ${joinNames(failed)}`),
                ),
          ),
        )
      }

      /** Messages in order, with a day separator whenever the date changes. */
      const roomMessageNodes = () => {
        const messages = Array.isArray(roomData.messages) ? roomData.messages : []
        const nodes = []
        let day = ''
        for (const message of messages) {
          const stamp = Date.parse(message.at)
          const key = Number.isNaN(stamp) ? '' : new Date(stamp).toDateString()
          const label = roomDayLabel(message.at, locale, t)
          if (label !== '' && key !== day) {
            day = key
            nodes.push(h('div', { key: `day:${key}`, className: 'am-room-day' }, h('span', null, label)))
          }
          nodes.push(roomMessageNode(message))
        }
        return nodes
      }

      // Show the lead first: the badge is easier to find there, and the room
      // member chips and the member dialog share this display order. Saving
      // still compares against the room's stored member list, never this order.
      const roomMemberVaults =
        roomLeadId === ''
          ? data.vaults
          : [...data.vaults].sort((left, right) =>
              left.id === roomLeadId ? -1 : right.id === roomLeadId ? 1 : 0,
            )
      // The strip is not a picker any more: only agents already in the room are
      // listed. "Choose agents" stays outside this filter so an empty room still
      // has an entry point into the management dialog.
      const joinedMemberVaults =
        roomData === null
          ? []
          : roomMemberVaults.filter(item => (roomData.room.members ?? []).includes(item.id))

      const roomMain =
        view !== 'rooms' || roomData === null
          ? null
          : h(
              'section',
              { className: 'am-main' },
              h(
                'header',
                { className: 'am-head am-room-head' },
                h(
                  'div',
                  { className: 'am-head-main' },
                  h('h2', { className: 'am-head-name' }, roomData.room.name),
                  h(
                    'div',
                    { className: 'am-head-sub am-room-stats' },
                    h('span', { className: 'am-room-stat' }, `${roomData.room.members.length} ${t('membersUnit')}`),
                    h('span', { className: 'am-room-stat' }, `${roomData.total} ${t('messagesUnit')}`),
                    boundTeam === null
                      ? null
                      : h('span', { className: 'am-room-stat is-team' }, `${t('roomTeam')}${t('labelSep')}${boundTeam.name}`),
                  ),
                ),
                h(
                  'div',
                  { className: 'am-head-actions' },
                  h(
                    'button',
                    { className: 'am-btn am-btn-sm', 'aria-haspopup': 'dialog', onClick: openMemberManager },
                    t('manageMembers'),
                  ),
                  h('button', { className: 'am-btn am-btn-sm am-btn-danger', onClick: () => void deleteRoom() }, t('deleteRoom')),
                ),
              ),
              h(
                'div',
                { className: 'am-room-members' },
                h(
                  'div',
                  { className: 'am-room-members-head' },
                  h(
                    'span',
                    { className: 'am-room-members-label' },
                    h('span', { className: 'am-room-members-title' }, t('roomMembers')),
                    h('span', { className: 'am-room-members-hint' }, t('roomMembersHint')),
                  ),
                  h(
                    'button',
                    {
                      className: 'am-btn am-btn-sm am-btn-ghost am-choose-agents',
                      'aria-haspopup': 'dialog',
                      onClick: openMemberManager,
                    },
                    `+ ${t('chooseAgents')}`,
                  ),
                ),
                h(
                  'div',
                  { className: 'am-members-list' },
                  joinedMemberVaults.length === 0
                    ? h('span', { className: 'am-members-empty' }, t('noRoomMembers'))
                    : joinedMemberVaults.map(item =>
                        h(
                          'button',
                          {
                            key: item.id,
                            className: 'am-member is-in',
                            title: t('manageMembers'),
                            'aria-haspopup': 'dialog',
                            onClick: openMemberManager,
                          },
                          h('span', { className: 'am-member-avatar', 'aria-hidden': 'true' }, initialOf(item.name)),
                          h('span', { className: 'am-member-name' }, item.name),
                          item.id === roomLeadId
                            ? h('span', { className: 'am-room-lead', title: t('roomLead') }, t('roomLead'))
                            : null,
                        ),
                      ),
                ),
              ),
              h(
                'div',
                {
                  className: 'am-room-flow',
                  ref: roomFlowRef,
                  onScroll: trackRoomScroll,
                },
                roomData.messages.length === 0
                  ? h(
                      'div',
                      { className: 'am-room-empty' },
                      h(
                        'svg',
                        {
                          className: 'am-room-empty-icon',
                          viewBox: '0 0 24 24',
                          fill: 'none',
                          stroke: 'currentColor',
                          strokeWidth: 1.6,
                          'aria-hidden': 'true',
                        },
                        h('path', { d: 'M4.5 5.5h15v10.5h-9l-6 4.5v-15z', strokeLinejoin: 'round' }),
                      ),
                      h('p', { className: 'am-room-empty-title' }, t('roomEmpty')),
                      h('p', { className: 'am-room-empty-hint' }, t('roomEmptyHint')),
                    )
                  : roomMessageNodes(),
              ),
              h(
                'div',
                { className: 'am-room-compose' },
                h(
                  'div',
                  { className: 'am-compose-box' },
                  h('textarea', {
                    className: 'am-textarea am-room-input',
                    value: roomDraft,
                    placeholder: t('roomPlaceholder'),
                    onChange: event => setRoomDraft(event.target.value),
                    onKeyDown: event => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        void sendRoom()
                      }
                    },
                  }),
                  h(
                    'div',
                    { className: 'am-compose-bar' },
                    h('span', { className: 'am-compose-hint' }, t('roomComposeHint')),
                    h(
                      'button',
                      {
                        className: 'am-btn am-btn-primary am-send',
                        disabled: busy !== '' || roomDraft.trim() === '',
                        onClick: () => void sendRoom(),
                      },
                      t('send'),
                    ),
                  ),
                ),
              ),
            )

      const roomPickMain =
        roomEntry && view === 'rooms' && roomId === ''
          ? h(
              'section',
              { className: 'am-main' },
              h(
                'div',
                { className: 'am-room-empty' },
                h(
                  'svg',
                  {
                    className: 'am-room-empty-icon',
                    viewBox: '0 0 24 24',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    'aria-hidden': 'true',
                  },
                  h('path', { d: 'M4.5 5.5h15v10.5h-9l-6 4.5v-15z', strokeLinejoin: 'round' }),
                ),
                h('p', { className: 'am-room-empty-title' }, rooms.length === 0 ? t('roomsEmpty') : t('roomPick')),
              ),
            )
          : null

      const memberModal =
        memberOpen && roomData !== null
          ? h(
              'div',
              {
                className: 'am-modal-mask',
                onMouseDown: event => {
                  if (event.target === event.currentTarget) closeMemberManager()
                },
              },
              h(
                'div',
                {
                  className: 'am-modal am-member-modal',
                  role: 'dialog',
                  'aria-modal': 'true',
                  'aria-label': t('manageMembers'),
                },
                h(
                  'div',
                  { className: 'am-member-modal-head' },
                  h('h3', { className: 'am-member-modal-title' }, t('manageMembers')),
                  h('p', { className: 'am-member-modal-hint' }, t('manageMembersHint')),
                ),
                h(
                  'div',
                  { className: 'am-member-modal-list' },
                  roomMemberVaults.map(item => {
                    const checked = memberDraft.includes(item.id)
                    return h(
                      'label',
                      { key: item.id, className: `am-member-row${checked ? ' is-on' : ''}` },
                      h('input', {
                        type: 'checkbox',
                        className: 'am-member-check',
                        checked,
                        disabled: memberSaving,
                        onChange: () => toggleMemberDraft(item.id),
                      }),
                      h('span', { className: 'am-member-avatar', 'aria-hidden': 'true' }, initialOf(item.name)),
                      h('span', { className: 'am-member-row-name' }, item.name),
                      item.id === roomLeadId
                        ? h('span', { className: 'am-room-lead', title: t('roomLead') }, t('roomLead'))
                        : null,
                    )
                  }),
                ),
                memberError === '' ? null : h('p', { className: 'am-member-error', role: 'alert' }, memberError),
                h(
                  'div',
                  { className: 'am-modal-actions' },
                  h(
                    'button',
                    { className: 'am-btn am-btn-sm', disabled: memberSaving, onClick: closeMemberManager },
                    t('manageCancel'),
                  ),
                  h(
                    'button',
                    {
                      className: 'am-btn am-btn-sm am-btn-primary',
                      disabled: memberSaving,
                      'aria-busy': memberSaving ? 'true' : 'false',
                      onClick: () => void confirmMemberDraft(),
                    },
                    memberSaving ? t('busy') : t('manageConfirm'),
                  ),
                ),
              ),
            )
          : null

      const confirmModal = confirmView
        ? h(
            'div',
            {
              className: 'am-modal-mask',
              onMouseDown: event => {
                if (event.target === event.currentTarget) settleConfirm(false)
              },
            },
            h(
              'div',
              { className: 'am-modal', role: 'dialog', 'aria-modal': 'true' },
              h('p', { className: 'am-modal-text' }, confirmView.text),
              h(
                'div',
                { className: 'am-modal-actions' },
                h('button', { className: 'am-btn am-btn-sm', onClick: () => settleConfirm(false) }, t('confirmCancel')),
                h(
                  'button',
                  { className: 'am-btn am-btn-sm am-btn-danger', autoFocus: true, onClick: () => settleConfirm(true) },
                  t('confirmDelete'),
                ),
              ),
            ),
          )
        : null

      return h(
        'div',
        { className: `am-root${memberOpen ? ' am-modal-open' : ''}` },
        side,
        view === 'rooms' ? roomMain ?? roomPickMain : main,
        confirmModal,
        memberModal,
      )
    }

    // ── new-conversation agent picker ───────────────────────────────────────
    // The New Session row already knows its session id, so the choice is written
    // straight onto that conversation instead of a global switch.
    // ── team page: projects, tasks, reports ─────────────────────────────────
    function TeamPage(props) {
      const { t, call, busy, locale, askConfirm } = props
      const [state, setState] = useState(null)
      const [selected, setSelected] = useState('')
      const [project, setProject] = useState(null)
      const [creating, setCreating] = useState(false)
      const [draft, setDraft] = useState({ name: '', lead: '', members: [], capacity: 3, roomId: '', autoRoom: true })
      const [taskOpen, setTaskOpen] = useState(false)
      const [taskDraft, setTaskDraft] = useState({ title: '', brief: '', acceptance: '', assignee: '' })
      const [openTask, setOpenTask] = useState('')

      const reload = useCallback(async () => {
        const next = await call('team.state')
        if (!next) return
        setState(next)
        setSelected(current => (current !== '' && next.projects.some(item => item.id === current) ? current : (next.projects[0]?.id ?? '')))
      }, [call])

      const loadProject = useCallback(async id => {
        if (id === '') {
          setProject(null)
          return
        }
        const next = await call('team.project', { id })
        if (next) setProject(next)
      }, [call])

      useEffect(() => {
        void reload()
      }, [reload])
      useEffect(() => {
        void loadProject(selected)
      }, [selected, loadProject])

      const agents = state?.agents ?? []
      const nameOf = id => agents.find(item => item.id === id)?.name ?? id
      const roomNameOf = id => (state?.rooms ?? []).find(room => room.id === id)?.name ?? id
      const statusLabel = {
        open: t('teamStatusOpen'),
        assigned: t('teamStatusAssigned'),
        running: t('teamStatusRunning'),
        waiting: t('teamStatusWaiting'),
        review: t('teamStatusReview'),
        blocked: t('teamStatusBlocked'),
        failed: t('teamStatusFailed'),
        done: t('teamStatusDone'),
        cancelled: t('teamStatusCancelled'),
      }
      const statusColor = {
        running: 'var(--dsw-alias-state-success-primary)',
        done: 'var(--dsw-alias-state-success-primary)',
        review: 'var(--dsw-alias-state-business-primary)',
        blocked: 'var(--dsw-alias-state-danger-primary)',
        failed: 'var(--dsw-alias-state-danger-primary)',
        cancelled: 'var(--dsw-alias-label-tertiary)',
      }

      const chip = (key, label, active, onClick) =>
        h(
          'button',
          { key, className: `am-btn am-btn-sm${active ? ' am-btn-primary' : ' am-btn-ghost'}`, disabled: busy !== '', onClick },
          label,
        )
      const toggleDraftMember = id =>
        setDraft(current => ({
          ...current,
          members: current.members.includes(id) ? current.members.filter(item => item !== id) : [...current.members, id],
        }))
      // Member candidates are only agents no other active team owns; the
      // current lead/members stay excluded from their own team's picker.
      const memberCandidatesFor = (exceptProjectId, excluded) =>
        teamRosterCandidates(state?.projects ?? [], agents, exceptProjectId, excluded)
      const createMemberCandidates = memberCandidatesFor('', [draft.lead])
      const addMemberCandidates =
        project === null ? [] : memberCandidatesFor(project.id, [project.lead, ...project.members])

      const createProject = async () => {
        const created = await call('team.create', {
          name: draft.name,
          lead: draft.lead,
          members: draft.members,
          capacity: draft.capacity,
          ...(draft.roomId === '' ? {} : { roomId: draft.roomId }),
          ...(draft.autoRoom && draft.roomId === '' ? { autoRoom: true } : { autoRoom: false }),
        })
        if (!created) return
        setCreating(false)
        setDraft({ name: '', lead: '', members: [], capacity: 3, roomId: '', autoRoom: true })
        await reload()
        setSelected(created.id)
      }
      const addMember = async member => {
        await call('team.member.add', { project: selected, member })
        await loadProject(selected)
        await reload()
      }
      const removeMember = async member => {
        await call('team.member.remove', { project: selected, member })
        await loadProject(selected)
        await reload()
      }
      const createTask = async () => {
        const created = await call('team.task.create', {
          project: selected,
          title: taskDraft.title,
          brief: taskDraft.brief,
          acceptance: taskDraft.acceptance,
          ...(taskDraft.assignee === '' ? {} : { assignee: taskDraft.assignee }),
        })
        if (!created) return
        setTaskOpen(false)
        setTaskDraft({ title: '', brief: '', acceptance: '', assignee: '' })
        await loadProject(selected)
        await reload()
      }
      const assignTask = async (task, member) => {
        await call('team.task.assign', { project: selected, task, member })
        await loadProject(selected)
        await reload()
      }
      const closeTask = async (task, outcome) => {
        await call('team.task.close', { project: selected, task, outcome })
        await loadProject(selected)
        await reload()
      }
      const bindRoom = async () => {
        if (project === null) return
        await call('team.room.bind', { project: project.id })
        await loadProject(selected)
        await reload()
      }
      const archiveProject = async () => {
        if (project === null) return
        const ok = typeof askConfirm === 'function' ? await askConfirm(t('teamArchiveConfirm').replace('{name}', project.name)) : true
        if (!ok) return
        await call('team.project.archive', { id: project.id })
        await reload()
      }

      const projectForm = h(
        'div',
        { className: 'am-card', style: { marginBottom: '12px' } },
        h('span', { className: 'am-label' }, t('teamNew')),
        h('input', { className: 'am-input', placeholder: t('teamName'), value: draft.name, onChange: event => setDraft(current => ({ ...current, name: event.target.value })) }),
        h('span', { className: 'am-label' }, t('teamLead')),
        h('div', { className: 'am-row' }, agents.map(agent => chip(`lead-${agent.id}`, agent.name, draft.lead === agent.id, () => setDraft(current => ({ ...current, lead: agent.id }))))),
        h('span', { className: 'am-label' }, t('teamMembers')),
        createMemberCandidates.length === 0
          ? h('p', { className: 'am-note-dim' }, t('teamNoFreeAgents'))
          : h('div', { className: 'am-row' }, createMemberCandidates.map(agent => chip(`member-${agent.id}`, agent.name, draft.members.includes(agent.id), () => toggleDraftMember(agent.id)))),
        h(
          'div',
          { className: 'am-row' },
          h('span', { className: 'am-label' }, t('teamCapacity')),
          h('input', { className: 'am-input am-input-sm', type: 'number', min: 1, max: 10, value: draft.capacity, onChange: event => setDraft(current => ({ ...current, capacity: Number(event.target.value) || 3 })) }),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => setCreating(false) }, t('teamCancel')),
          h('button', { className: 'am-btn am-btn-sm am-btn-primary', disabled: busy !== '' || draft.name.trim() === '' || draft.lead === '', onClick: () => void createProject() }, t('teamCreate')),
        ),
        h('span', { className: 'am-label' }, t('teamRoom')),
        h(
          'div',
          { className: 'am-row' },
          chip('room-auto', t('teamRoomAuto'), draft.autoRoom && draft.roomId === '', () => setDraft(current => ({ ...current, roomId: '', autoRoom: true }))),
          chip('room-none', t('teamRoomNone'), !draft.autoRoom && draft.roomId === '', () => setDraft(current => ({ ...current, roomId: '', autoRoom: false }))),
          (state?.rooms ?? []).map(room =>
            chip(`room-${room.id}`, room.name, draft.roomId === room.id, () => setDraft(current => ({ ...current, roomId: room.id, autoRoom: false }))),
          ),
        ),
      )

      const projectView = project === null
        ? null
        : h(
            'div',
            {},
            h(
              'div',
              { className: 'am-row' },
              h('h2', { className: 'am-head-name', style: { margin: 0 } }, project.name),
              h('span', { className: 'am-tag' }, `${t('teamCapacity')} ${project.running ?? 0}/${project.capacity}`),
              project.roomId === ''
                ? (project.status === 'archived'
                    ? null
                    : h('button', { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => void bindRoom() }, t('teamRoomBind')))
                : h('span', { className: 'am-tag' }, `${t('teamRoom')} · ${roomNameOf(project.roomId)}`),
              project.status === 'archived' ? h('span', { className: 'am-tag' }, t('teamArchived')) : null,
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                { className: 'am-btn am-btn-sm am-btn-ghost', disabled: busy !== '' || project.status === 'archived', onClick: () => void archiveProject() },
                t('teamArchive'),
              ),
              h('button', { className: 'am-btn am-btn-sm', disabled: busy !== '' || project.status === 'archived', onClick: () => setTaskOpen(value => !value) }, t('teamNewTask')),
            ),
            h('p', { className: 'am-note' }, `${t('teamLead')}: ${nameOf(project.lead)}`),
            h('span', { className: 'am-label' }, t('teamMembers')),
            project.members.length === 0 && addMemberCandidates.length === 0
              ? null
              : h(
                  'div',
                  { className: 'am-row', style: { marginBottom: '10px' } },
                  project.members.map(member =>
                    h(
                      'span',
                      { key: member, className: 'am-tag' },
                      nameOf(member),
                      h('button', { className: 'am-btn am-btn-sm am-btn-ghost', disabled: busy !== '' || project.status === 'archived', onClick: () => void removeMember(member) }, '×'),
                    ),
                  ),
                  addMemberCandidates.map(agent =>
                    h(
                      'button',
                      { key: `add-${agent.id}`, className: 'am-btn am-btn-sm am-btn-ghost', disabled: busy !== '' || project.status === 'archived', onClick: () => void addMember(agent.id) },
                      `+ ${agent.name}`,
                    ),
                  ),
                ),
            addMemberCandidates.length === 0 ? h('p', { className: 'am-note-dim' }, t('teamNoFreeAgents')) : null,
            taskOpen
              ? h(
                  'div',
                  { className: 'am-card', style: { marginBottom: '12px' } },
                  h('span', { className: 'am-label' }, t('teamNewTask')),
                  h('input', { className: 'am-input', placeholder: t('teamTitle'), value: taskDraft.title, onChange: event => setTaskDraft(current => ({ ...current, title: event.target.value })) }),
                  h('textarea', { className: 'am-textarea am-textarea-sm', placeholder: t('teamBrief'), value: taskDraft.brief, onChange: event => setTaskDraft(current => ({ ...current, brief: event.target.value })) }),
                  h('input', { className: 'am-input', placeholder: t('teamAcceptance'), value: taskDraft.acceptance, onChange: event => setTaskDraft(current => ({ ...current, acceptance: event.target.value })) }),
                  h('span', { className: 'am-label' }, t('teamAssignee')),
                  h(
                    'div',
                    { className: 'am-row' },
                    chip('assignee-none', t('teamUnassigned'), taskDraft.assignee === '', () => setTaskDraft(current => ({ ...current, assignee: '' }))),
                    project.members.map(member => chip(`assignee-${member}`, nameOf(member), taskDraft.assignee === member, () => setTaskDraft(current => ({ ...current, assignee: member })))),
                  ),
                  h(
                    'div',
                    { className: 'am-row am-row-end' },
                    h('button', { className: 'am-btn am-btn-sm', disabled: busy !== '', onClick: () => setTaskOpen(false) }, t('teamCancel')),
                    h('button', { className: 'am-btn am-btn-sm am-btn-primary', disabled: busy !== '' || taskDraft.title.trim() === '' || taskDraft.brief.trim() === '', onClick: () => void createTask() }, t('teamCreate')),
                  ),
                )
              : null,
            h('span', { className: 'am-label' }, t('teamTasks')),
            project.tasks.length === 0
              ? h('p', { className: 'am-note-dim' }, t('teamNoTasks'))
              : h(
                  'div',
                  { className: 'am-list' },
                  project.tasks
                    .slice()
                    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
                    .map(task => {
                      const latest = task.attempts.length > 0 ? task.attempts[task.attempts.length - 1] : null
                      const report = latest?.report
                      const open = openTask === task.id
                      return h(
                        'div',
                        { key: task.id, className: 'am-card' },
                        h(
                          'div',
                          { className: 'am-row' },
                          h('button', { className: 'am-btn am-btn-sm am-btn-ghost', onClick: () => setOpenTask(open ? '' : task.id) }, open ? '▾' : '▸'),
                          h('span', { className: 'am-tag', style: { color: statusColor[task.status] ?? 'inherit' } }, statusLabel[task.status] ?? task.status),
                          h('span', { className: 'am-item-title' }, task.title),
                          h('span', { style: { flex: 1 } }),
                          h('span', { className: 'am-note-dim' }, task.assignee === '' ? t('teamUnassigned') : nameOf(task.assignee)),
                          h('span', { className: 'am-note-dim' }, ago(task.updatedAt, locale)),
                        ),
                        open
                          ? h(
                              'div',
                              { style: { paddingLeft: '28px' } },
                              task.brief === '' ? null : h('p', { className: 'am-note' }, task.brief),
                              task.acceptance === '' ? null : h('p', { className: 'am-note-dim' }, `${t('teamAcceptance')}: ${task.acceptance}`),
                              report === undefined
                                ? null
                                : h(
                                    'div',
                                    { className: 'am-card' },
                                    h('span', { className: 'am-label' }, `${t('teamReport')} · ${statusLabel[report.state] ?? report.state}`),
                                    h('p', { className: 'am-note' }, report.summary),
                                    report.question === undefined || report.question === '' ? null : h('p', { className: 'am-note' }, `${t('teamQuestion')}: ${report.question}`),
                                    report.files === undefined || report.files.length === 0 ? null : h('p', { className: 'am-mono' }, report.files.join(', ')),
                                    report.knowledge === undefined || report.knowledge.length === 0
                                      ? null
                                      : h('p', { className: 'am-mono' }, `knowledge: ${report.knowledge.join(', ')}`),
                                  ),
                              h(
                                'div',
                                { className: 'am-row' },
                                h('span', { className: 'am-label' }, t('teamAssign')),
                                project.status === 'archived' ? null : project.members.map(member => chip(`task-assign-${task.id}-${member}`, nameOf(member), task.assignee === member, () => void assignTask(task.id, member))),
                                h('span', { style: { flex: 1 } }),
                                h('button', { className: 'am-btn am-btn-sm am-btn-primary', disabled: busy !== '' || ['done', 'cancelled'].includes(task.status), onClick: () => void closeTask(task.id, 'done') }, t('teamDone')),
                                h('button', { className: 'am-btn am-btn-sm am-btn-danger', disabled: busy !== '' || ['done', 'cancelled'].includes(task.status), onClick: () => void closeTask(task.id, 'cancelled') }, t('teamCancelTask')),
                              ),
                            )
                          : null,
                      )
                    }),
                ),
          )

      return h(
        'div',
        { className: 'am-split' },
        h(
          'header',
          { className: 'am-head' },
          h('div', { className: 'am-head-main' }, h('h2', { className: 'am-head-name' }, t('team')), h('p', { className: 'am-head-sub' }, t('teamHint'))),
          h('div', { className: 'am-head-actions' }, h('button', { className: 'am-btn am-btn-sm am-btn-primary', disabled: busy !== '', onClick: () => setCreating(value => !value) }, t('teamNew'))),
        ),
        creating ? projectForm : null,
        state === null
          ? h('div', { className: 'am-empty' }, '…')
          : state.projects.length === 0
            ? h('div', { className: 'am-empty' }, t('teamEmpty'))
            : h(
                'div',
                {},
                h(
                  'div',
                  { className: 'am-row', style: { marginBottom: '10px' } },
                  state.projects.map(item =>
                    h(
                      'button',
                      {
                        key: item.id,
                        className: `am-btn am-btn-sm${item.id === selected ? ' am-btn-primary' : ''}`,
                        onClick: () => setSelected(item.id),
                      },
                      `${item.name} (${item.tasks.active}/${item.tasks.total})`,
                    ),
                  ),
                ),
                projectView,
              ),
      )
    }

    function HeroAgentPicker(props) {
      const t = useLocale(props)
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [vaults, setVaults] = useState(null)
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        if (sessionId === '') return undefined
        let alive = true
        request('/state')
          .then(payload => {
            if (!alive) return
            const list = payload.state.vaults ?? []
            setVaults(list)
            const bound = (payload.state.bindings ?? []).find(item => item.sessionId === sessionId)
            setValue(bound ? bound.agentId : '')
          })
          .catch(() => {
            if (alive) setVaults([])
          })
        return () => {
          alive = false
        }
      }, [sessionId])

      if (sessionId === '' || vaults === null || vaults.length === 0) return null

      const change = next => {
        setValue(next)
        setBusy(true)
        request('/op', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'binding.set', args: { sessionId, agentId: next } }),
        })
          .catch(() => {})
          .then(() => setBusy(false))
      }

      return h(
        'label',
        { className: 'am-hero', title: t('inheritHint') },
        h('span', null, t('binding')),
        h(
          'select',
          { value, disabled: busy, onChange: event => change(event.target.value) },
          h('option', { value: '' }, t('noAgent')),
          vaults.map(item => h('option', { key: item.id, value: item.id }, item.name)),
        ),
      )
    }

    // ── sidebar icon ────────────────────────────────────────────────────────
    function Icon(props) {
      const size = typeof props.size === 'number' ? props.size : 18
      const stroke = props.active ? 'var(--dsw-alias-state-business-primary)' : 'currentColor'
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke,
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('circle', { cx: 12, cy: 8, r: 3.2 }),
        h('path', { d: 'M5.5 20c0-3.2 2.9-5.2 6.5-5.2s6.5 2 6.5 5.2' }),
        h('path', { d: 'M17.4 5.2h3.2M17.4 8h3.2M17.4 10.8h3.2' }),
      )
    }

    /** Sidebar glyph for the rooms entry: two stacked speech bubbles, so it
        reads as a conversation list rather than another agent. */
    function RoomIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 18
      const stroke = props.active ? 'var(--dsw-alias-state-business-primary)' : 'currentColor'
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke,
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { d: 'M4.5 5.5h11.5v8H10l-3.5 3v-3H4.5v-8z' }),
        h('path', { d: 'M8.5 11.8h7.5v6h-3l-2.5 2v-2h-2v-6z' }),
      )
    }

    // ── activation ──────────────────────────────────────────────────────────
    function apply(ctx) {
      const t = ctx.locale.bind(NS)

      ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'agent-memory: dictionaries')

      ctx.effect(() => {
        const unsubscribe = ctx.locale.subscribe(() => {
          for (const listener of localeListeners) listener()
        })
        return unsubscribe
      }, 'agent-memory: locale notifications')

      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'agent-memory')
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'agent-memory: styles')

      // Bound conversations live under their agent, not the workspace list.
      // DSH offers no filter seat for that list, so hide its rows by session id
      // and mount an agent-shaped section right above the workspace browser.
      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'agent-memory-hide')
        document.head.appendChild(style)
        let stopped = false
        let applied = ''
        let sectionOpen = true
        let teamsOpen = true
        let lastAgents = []
        let bannerSessionId = ''
        let observer = null
        let observedRoot = null
        let layoutReported = false
        const collapsed = new Set()
        const collapsedProjects = new Set()
        let lastListSignature = ''
        let lastProjects = []
        let lastVaultNames = new Map()
        let lastRooms = new Map()
        let searchQuery = ''
        let searchOpen = false
        let sortMode = 'recent'
        let showArchived = true
        let viewOpen = false
        // One switch for "agents only": every conversation row hidden, names
        // only. Persisted, because this is a working style, not a one-off.
        let compactAll = false
        // The team block has the same working style: project names only.
        let teamsCompact = false
        let teamsViewOpen = false
        const prefsKey = 'agent-memory:sidebar'
        try {
          const saved = JSON.parse(window.localStorage.getItem(prefsKey) ?? '{}')
          if (saved?.sort === 'recent' || saved?.sort === 'name') sortMode = saved.sort
          if (typeof saved?.showArchived === 'boolean') showArchived = saved.showArchived
          if (typeof saved?.sectionOpen === 'boolean') sectionOpen = saved.sectionOpen
          if (typeof saved?.teamsOpen === 'boolean') teamsOpen = saved.teamsOpen
          if (typeof saved?.compactAll === 'boolean') compactAll = saved.compactAll
          if (typeof saved?.teamsCompact === 'boolean') teamsCompact = saved.teamsCompact
        } catch {
          /* storage can be unavailable in hardened compositions */
        }
        const savePrefs = () => {
          try {
            window.localStorage.setItem(prefsKey, JSON.stringify({ sort: sortMode, showArchived, sectionOpen, teamsOpen, compactAll, teamsCompact }))
          } catch {
            /* ignore */
          }
        }
        const openCreateAgent = () => {
          const layout = ctx.get('layout')
          if (layout !== undefined && typeof layout.selectPanel === 'function') {
            try {
              layout.selectPanel('agent-memory')
            } catch {
              /* panel id moved in a newer shell */
            }
          }
          if (typeof sidebarBridge.onRequestCreateAgent === 'function') sidebarBridge.onRequestCreateAgent()
          else sidebarBridge.createAgent = true
        }
        // Same glyph language as the shell: 14px stroked icons, no emoji.
        const ICON = {
          search:
            '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="7" cy="7" r="4.2"/><path d="M10.6 10.6 13.7 13.7"/></svg>',
          view:
            '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 5h11M2.5 11h11"/><circle cx="10.5" cy="5" r="1.7"/><circle cx="5.5" cy="11" r="1.7"/></svg>',
          add:
            '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>',
          compact:
            '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.2 8 3l4 3.2M4 9.8 8 13l4-3.2"/></svg>',
          chevron:
            '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5"/></svg>',
        }

        // ── right-click menu, multi-select and the actions on them ───────────
        // Selection lives outside the DOM: the section repaints on every sync
        // and every filter change, and a lost selection would lose the menu's
        // target halfway through.
        const ctxSelected = new Set()
        let ctxAgentId = ''
        let ctxAnchor = { agentId: '', sessionId: '' }
        let ctxMenu = null
        let ctxDetach = null
        let ctxToast = null
        let ctxToastTimer = 0
        let visibleSessions = []

        const postOp = (op, args) =>
          request('/op', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op, args }),
          })

        const showToast = (text, failed = false) => {
          if (ctxToast !== null) ctxToast.remove()
          window.clearTimeout(ctxToastTimer)
          ctxToast = document.createElement('div')
          ctxToast.className = `am-toast-bar${failed ? ' is-failed' : ''}`
          ctxToast.textContent = text
          document.body.appendChild(ctxToast)
          ctxToastTimer = window.setTimeout(() => {
            ctxToast?.remove()
            ctxToast = null
          }, 2400)
        }

        // The sidebar lives outside the React panel, so it cannot borrow the
        // panel's modal. Keep the same promise shape and CSS classes here:
        // window.confirm() is silently dropped by some embedded webviews.
        let confirmMask = null
        let confirmResolve = null
        let confirmKeys = null
        const settleSidebarConfirm = ok => {
          if (confirmResolve === null) return
          const resolve = confirmResolve
          confirmResolve = null
          if (confirmKeys !== null) {
            window.removeEventListener('keydown', confirmKeys, true)
            confirmKeys = null
          }
          if (confirmMask !== null) {
            confirmMask.remove()
            confirmMask = null
          }
          resolve(ok)
        }
        const askConfirm = text =>
          new Promise(resolve => {
            settleSidebarConfirm(false)
            confirmResolve = resolve
            const mask = document.createElement('div')
            mask.className = 'am-modal-mask'
            const modal = document.createElement('div')
            modal.className = 'am-modal'
            modal.setAttribute('role', 'dialog')
            modal.setAttribute('aria-modal', 'true')
            const message = document.createElement('p')
            message.className = 'am-modal-text'
            message.textContent = text
            const actions = document.createElement('div')
            actions.className = 'am-modal-actions'
            const cancel = document.createElement('button')
            cancel.type = 'button'
            cancel.className = 'am-btn am-btn-sm'
            cancel.textContent = t('confirmCancel')
            cancel.addEventListener('click', () => settleSidebarConfirm(false))
            const okButton = document.createElement('button')
            okButton.type = 'button'
            okButton.className = 'am-btn am-btn-sm am-btn-primary'
            okButton.textContent = t('archiveDo')
            okButton.addEventListener('click', () => settleSidebarConfirm(true))
            actions.append(cancel, okButton)
            modal.append(message, actions)
            mask.appendChild(modal)
            mask.addEventListener('mousedown', event => {
              if (event.target === mask) settleSidebarConfirm(false)
            })
            document.body.appendChild(mask)
            confirmMask = mask
            confirmKeys = event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                settleSidebarConfirm(false)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                settleSidebarConfirm(true)
              }
            }
            window.addEventListener('keydown', confirmKeys, true)
            try {
              okButton.focus()
            } catch {
              /* focus can be refused while the panel repaints */
            }
          })

        const closeContextMenu = () => {
          if (ctxDetach !== null) {
            ctxDetach()
            ctxDetach = null
          }
          if (ctxMenu !== null) {
            ctxMenu.remove()
            ctxMenu = null
          }
        }

        /** `items` are { head } | { separator: true } | { label, hint?, disabled?, run }. */
        const openContextMenu = (event, items) => {
          closeContextMenu()
          const menu = document.createElement('div')
          menu.className = 'am-ctx'
          menu.setAttribute('role', 'menu')
          menu.innerHTML = items
            .map((item, index) => {
              if (item.separator === true) return '<div class="am-ctx-sep" role="separator"></div>'
              if (typeof item.head === 'string') return `<div class="am-ctx-head">${escape(item.head)}</div>`
              return (
                `<button type="button" class="am-ctx-item" role="menuitem" data-ctx="${index}"${item.disabled === true ? ' disabled' : ''}>` +
                `<span class="am-ctx-label">${escape(item.label)}</span>` +
                (item.hint ? `<span class="am-ctx-hint">${escape(item.hint)}</span>` : '') +
                `</button>`
              )
            })
            .join('')
          document.body.appendChild(menu)
          // Measure before showing so the first paint never flashes at 0,0.
          menu.style.visibility = 'hidden'
          const box = menu.getBoundingClientRect()
          const left = Math.min(Math.max(8, event.clientX), Math.max(8, window.innerWidth - box.width - 8))
          const top = Math.min(Math.max(8, event.clientY), Math.max(8, window.innerHeight - box.height - 8))
          menu.style.left = `${left}px`
          menu.style.top = `${top}px`
          menu.style.visibility = ''
          menu.addEventListener('click', clicked => {
            const button = clicked.target.closest('[data-ctx]')
            if (button === null || button.disabled === true) return
            const item = items[Number(button.getAttribute('data-ctx'))]
            if (item === undefined || typeof item.run !== 'function') return
            closeContextMenu()
            item.run()
          })
          menu.addEventListener('keydown', key => {
            if (key.key !== 'ArrowDown' && key.key !== 'ArrowUp') return
            key.preventDefault()
            const buttons = [...menu.querySelectorAll('.am-ctx-item:not([disabled])')]
            if (buttons.length === 0) return
            const current = buttons.indexOf(document.activeElement)
            const next =
              key.key === 'ArrowDown' ? (current + 1) % buttons.length : (current - 1 + buttons.length) % buttons.length
            buttons[next].focus()
          })
          const first = menu.querySelector('.am-ctx-item:not([disabled])')
          if (first !== null) {
            try {
              first.focus()
            } catch {
              /* focus can be refused while the sidebar repaints */
            }
          }
          ctxMenu = menu
          const onDown = down => {
            if (!menu.contains(down.target)) closeContextMenu()
          }
          const onKey = down => {
            if (down.key !== 'Escape') return
            down.preventDefault()
            closeContextMenu()
          }
          const onAway = () => closeContextMenu()
          window.addEventListener('pointerdown', onDown, true)
          window.addEventListener('keydown', onKey, true)
          window.addEventListener('resize', onAway)
          window.addEventListener('blur', onAway)
          document.addEventListener('scroll', onAway, true)
          ctxDetach = () => {
            window.removeEventListener('pointerdown', onDown, true)
            window.removeEventListener('keydown', onKey, true)
            window.removeEventListener('resize', onAway)
            window.removeEventListener('blur', onAway)
            document.removeEventListener('scroll', onAway, true)
          }
        }

        const agentNameOf = agentId => lastAgents.find(agent => agent.agentId === agentId)?.name ?? ''
        const levelOfSession = sessionId => {
          for (const agent of lastAgents) {
            const found = agent.sessions.find(item => item.sessionId === sessionId)
            if (found !== undefined) return found.archive ?? ''
          }
          return ''
        }

        const openSession = sessionId => {
          const ui = ctx.get('uiWorkspace')
          if (sessionId !== '' && ui !== undefined && typeof ui.openSession === 'function') ui.openSession(sessionId)
        }

        const runArchive = async level => {
          const ids = [...ctxSelected]
          if (ids.length === 0) return
          const results = await Promise.allSettled(ids.map(sessionId => postOp('archive.set', { sessionId, level })))
          const failed = results.find(result => result.status === 'rejected')
          if (failed !== undefined) {
            showToast(`${t('ctxFailed')}${t('labelSep')}${String(failed.reason?.message ?? failed.reason ?? '')}`, true)
          } else {
            showToast(level === 'strong' ? t('ctxDoneStrong') : level === 'weak' ? t('ctxDoneArchive') : t('ctxDoneUnarchive'))
          }
          // Archiving from here would otherwise make the row vanish and leave the
          // user with no visible way back, so reveal archived rows once.
          if (level === 'weak' && !showArchived) {
            showArchived = true
            savePrefs()
          }
          ctxSelected.clear()
          ctxAnchor = { agentId: '', sessionId: '' }
          await sync()
        }

        const createSessionForAgent = async agentId => {
          const agent = lastAgents.find(item => item.agentId === agentId)
          const workspaceId =
            agent?.sessions.find(item => typeof item.workspaceId === 'string' && item.workspaceId !== '')?.workspaceId ?? ''
          try {
            const payload = await postOp('agent.newSession', { id: agentId, workspaceId })
            const sessionId = String(payload?.value?.sessionId ?? '')
            if (sessionId !== '') openSession(sessionId)
            showToast(t('ctxDoneNew'))
            await sync()
          } catch (error) {
            showToast(`${t('ctxFailed')}${t('labelSep')}${String(error?.message ?? error)}`, true)
          }
        }

        const openSessionMenu = event => {
          const ids = [...ctxSelected]
          const levels = ids.map(levelOfSession)
          const agentId = ctxAnchor.agentId
          const name = agentNameOf(agentId)
          const items = []
          if (ids.length > 1) items.push({ head: `${t('ctxSelected')} ${ids.length} ${t('ctxUnit')}` })
          items.push({ label: t('ctxOpen'), run: () => openSession(ids[0] ?? '') })
          items.push({ separator: true })
          items.push({
            label: t('ctxArchive'),
            hint: t('ctxArchiveHint'),
            disabled: levels.every(level => level !== ''),
            run: () => void runArchive('weak'),
          })
          items.push({
            label: t('ctxToStrong'),
            hint: t('ctxToStrongHint'),
            disabled: levels.every(level => level === 'strong'),
            run: () => void runArchive('strong'),
          })
          items.push({
            label: t('ctxUnarchive'),
            hint: t('ctxUnarchiveHint'),
            disabled: levels.every(level => level === ''),
            run: () => void runArchive(''),
          })
          if (agentId !== '') {
            items.push({ separator: true })
            items.push({
              label: name === '' ? t('ctxNewSession') : `${t('ctxNewSession')} · ${name}`,
              hint: t('ctxNewSessionHint'),
              run: () => void createSessionForAgent(agentId),
            })
          }
          openContextMenu(event, items)
        }

        const openAgentMenu = event => {
          const agentId = ctxAgentId
          const agent = lastAgents.find(item => item.agentId === agentId)
          if (agent === undefined) return
          const open = !compactAll && !collapsed.has(agentId)
          openContextMenu(event, [
            { head: agent.name },
            { label: t('ctxNewSession'), hint: t('ctxNewSessionHint'), run: () => void createSessionForAgent(agentId) },
            { separator: true },
            {
              label: open ? t('ctxCollapse') : t('ctxExpand'),
              run: () => {
                if (open) collapsed.add(agentId)
                else collapsed.delete(agentId)
                const host = document.getElementById('am-sidebar-agents')
                if (host !== null) renderSection(host)
              },
            },
          ])
        }

        /** Ctrl/Cmd toggles one row; Shift extends from the last anchor inside one agent. */
        const extendSelection = (sessionId, agentId, event) => {
          if (event.shiftKey && ctxAnchor.agentId === agentId && ctxAnchor.sessionId !== '') {
            const ids = visibleSessions.filter(item => item.agentId === agentId).map(item => item.sessionId)
            const from = ids.indexOf(ctxAnchor.sessionId)
            const to = ids.indexOf(sessionId)
            if (from !== -1 && to !== -1) {
              for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) ctxSelected.add(id)
              return
            }
          }
          if (ctxSelected.has(sessionId)) ctxSelected.delete(sessionId)
          else ctxSelected.add(sessionId)
          ctxAnchor = { agentId, sessionId }
        }

        /** Header, search and view menu are created once so typing keeps focus. */
        const ensureChrome = host => {
          if (host.dataset.chrome === '1') return
          host.dataset.chrome = '1'
          host.innerHTML =
            `<div class="am-side-agents-head">` +
            `<button type="button" class="am-side-agents-title" data-action="panel" title="${escape(t('sidebarPanel'))}">${escape(t('sidebarAgents'))}</button>` +
            `<span class="am-side-agents-count" title="0">0</span>` +
            `<span class="am-side-agents-actions">` +
            `<button type="button" class="am-side-icon-btn am-side-compact-btn" data-action="compact-all" aria-pressed="false" title="${escape(t('sideCompactAll'))}" aria-label="${escape(t('sideCompactAll'))}">${ICON.compact}</button>` +
            `<button type="button" class="am-side-icon-btn" data-action="search" title="${escape(t('sideSearch'))}" aria-label="${escape(t('sideSearch'))}">${ICON.search}</button>` +
            `<button type="button" class="am-side-icon-btn" data-action="view" title="${escape(t('sideView'))}" aria-label="${escape(t('sideView'))}">${ICON.view}</button>` +
            `<button type="button" class="am-side-icon-btn" data-action="add-agent" title="${escape(t('sideAddAgent'))}" aria-label="${escape(t('sideAddAgent'))}">${ICON.add}</button>` +
            `<button type="button" class="am-side-icon-btn am-side-agents-toggle is-open" data-action="toggle-section" title="${escape(t('sidebarCollapse'))}" aria-label="${escape(t('sidebarCollapse'))}">${ICON.chevron}</button>` +
            `</span>` +
            `<span class="am-side-search">` +
            `<input class="am-side-search-input" type="search" spellcheck="false" placeholder="${escape(t('sideSearch'))}" />` +
            `<button type="button" class="am-side-icon-btn" data-action="close-search" title="${escape(t('sideClose'))}" aria-label="${escape(t('sideClose'))}">×</button>` +
            `</span>` +
            `</div>` +
            `<div class="am-side-view" hidden>` +
            `<div class="am-side-view-title">${escape(t('sideSort'))}</div>` +
            `<button type="button" class="am-side-view-item" data-action="sort" data-sort="recent">${escape(t('sideSortRecent'))}</button>` +
            `<button type="button" class="am-side-view-item" data-action="sort" data-sort="name">${escape(t('sideSortName'))}</button>` +
            `<div class="am-side-view-title">${escape(t('sideShow'))}</div>` +
            `<button type="button" class="am-side-view-item" data-action="toggle-archived" aria-pressed="true">${escape(t('sideShowArchived'))}</button>` +
            `<div class="am-side-view-title">${escape(t('sideGroup'))}</div>` +
            `<button type="button" class="am-side-view-item" data-action="collapse-all">${escape(t('sideCollapseAll'))}</button>` +
            `<button type="button" class="am-side-view-item" data-action="expand-all">${escape(t('sideExpandAll'))}</button>` +
            `</div>` +
            `<div class="am-side-agents-list"></div>`
          const input = host.querySelector('.am-side-search-input')
          input.addEventListener('input', () => {
            searchQuery = input.value
            renderSection(host)
          })
          input.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return
            if (input.value !== '') {
              input.value = ''
              searchQuery = ''
            } else {
              searchOpen = false
            }
            renderSection(host)
          })
        }

        const renderSection = host => {
          ensureChrome(host)
          const compactButton = host.querySelector('[data-action="compact-all"]')
          if (compactButton !== null) {
            compactButton.setAttribute('aria-pressed', compactAll ? 'true' : 'false')
            compactButton.classList.toggle('is-on', compactAll)
            const label = compactAll ? t('sideCompactOff') : t('sideCompactAll')
            compactButton.setAttribute('title', label)
            compactButton.setAttribute('aria-label', label)
          }
          const query = searchQuery.trim().toLowerCase()
          const matches = session =>
            String(session.title ?? '').toLowerCase().includes(query) ||
            String(session.workspaceTitle ?? '').toLowerCase().includes(query)
          const activeProjects = lastProjects.filter(project => project.status === 'active')
          // Agents that belong to a team move to their own dropdown, one block
          // per project; the flat list keeps the ungrouped agents.
          const projectOf = new Map()
          for (const project of activeProjects) {
            if (project.lead !== '') projectOf.set(project.lead, project)
            for (const member of project.members ?? []) projectOf.set(member, project)
          }
          const filtered = sessions =>
            sessions
              .filter(session => session.archive !== 'strong')
              .filter(session => showArchived || session.archive !== 'weak')
              .sort((left, right) => (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0))
          const visible = lastAgents
            .filter(agent => !projectOf.has(agent.agentId))
            .map(agent => {
              const nameHit = query !== '' && String(agent.name ?? '').toLowerCase().includes(query)
              return {
                ...agent,
                sessions: filtered(agent.sessions).filter(session => query === '' || nameHit || matches(session)),
              }
            })
            .filter(agent => agent.sessions.length > 0)
          if (visible.length === 0 && (query !== '' || lastAgents.length === 0)) {
            host.hidden = true
            return
          }
          host.hidden = false
          if (sortMode === 'name') visible.sort((left, right) => String(left.name).localeCompare(String(right.name), 'zh'))
          else {
            visible.sort(
              (left, right) =>
                (Number(right.sessions[0]?.updatedAt) || 0) - (Number(left.sessions[0]?.updatedAt) || 0),
            )
          }

          const projectRows = activeProjects
            .map(project => {
              const members = [
                { id: project.lead, lead: true },
                ...(project.members ?? []).map(id => ({ id, lead: false })),
              ].map(member => {
                const name = lastVaultNames.get(member.id) ?? member.id
                const agent = lastAgents.find(item => item.agentId === member.id)
                const nameHit = query !== '' && String(name).toLowerCase().includes(query)
                return {
                  ...member,
                  name,
                  sessions: filtered(agent?.sessions ?? []).filter(session => query === '' || nameHit || matches(session)),
                }
              })
              return { project, members }
            })
            .filter(entry => {
              if (query === '') return true
              if (String(entry.project.name ?? '').toLowerCase().includes(query)) return true
              return entry.members.some(member => member.sessions.length > 0 || member.name.toLowerCase().includes(query))
            })
          const total = visible.reduce((sum, agent) => sum + agent.sessions.length, 0)
          visibleSessions = [
            ...visible.flatMap(agent =>
              agent.sessions.map(session => ({ sessionId: session.sessionId, agentId: agent.agentId })),
            ),
            ...projectRows.flatMap(entry =>
              entry.members.flatMap(member =>
                member.sessions.map(session => ({ sessionId: session.sessionId, agentId: member.id })),
              ),
            ),
          ]
          const count = host.querySelector('.am-side-agents-count')
          count.textContent = String(total)
          count.title = String(total)
          host.querySelector('.am-side-agents-head').classList.toggle('is-searching', searchOpen)
          const toggle = host.querySelector('.am-side-agents-toggle')
          toggle.classList.toggle('is-open', sectionOpen)
          toggle.title = sectionOpen ? t('sidebarCollapse') : t('sidebarExpand')
          host.classList.toggle('is-collapsed', !sectionOpen)
          const view = host.querySelector('.am-side-view')
          view.hidden = !viewOpen || searchOpen
          for (const item of view.querySelectorAll('[data-action="sort"]')) {
            item.classList.toggle('is-active', item.getAttribute('data-sort') === sortMode)
          }
          view.querySelector('[data-action="toggle-archived"]').classList.toggle('is-active', showArchived)

          const list = host.querySelector('.am-side-agents-list')
          const signature = JSON.stringify([
            sectionOpen,
            // Without this the switch repainted nothing: every row is derived
            // from the same sessions, so the signature must name the mode too.
            compactAll,
            [...collapsed],
            [...collapsedProjects],
            activeProjects.map(project => [
              project.id,
              project.name,
              project.lead,
              project.members ?? [],
              project.roomId,
              project.tasks?.active,
              project.tasks?.total,
            ]),
            [...lastVaultNames],
            query,
            sortMode,
            showArchived,
            [...ctxSelected].sort(),
            ctxAgentId,
            visible,
          ])
          if (signature === lastListSignature) return
          lastListSignature = signature
          // Re-rendering replaces every row, and an innerHTML write puts the
          // list back at the top: the 5s sync changes the signature whenever a
          // session's running flag or timestamp moves, so the list snapped to
          // the top every few seconds while the user was reading it.
          const sessionRow = session => {
            const weak = session.archive === 'weak'
            const picked = ctxSelected.has(session.sessionId)
            const state =
              (session.running ? `<span class="am-side-session-dot" title="${escape(t('sideRunning'))}"></span>` : '') +
              (weak ? `<span class="am-side-session-tag">${escape(t('sideArchived'))}</span>` : '')
            return (
              `<button type="button" class="am-side-session${weak ? ' is-weak' : ''}${picked ? ' is-selected' : ''}" data-action="open" data-session="${escape(session.sessionId)}" aria-selected="${picked ? 'true' : 'false'}" title="${escape(weak ? t('archiveWeakHint') : session.title || '')}">` +
              `<span class="am-side-session-title">${escape(session.title || t('untitled'))}</span>` +
              `<span class="am-side-session-meta">${escape(session.workspaceTitle || t('sessionsNoWorkspace'))}</span>` +
              (state === '' ? '' : `<span class="am-side-session-state">${state}</span>`) +
              `</button>`
            )
          }
          const keepScroll = list.scrollTop
          const focusKey = focusKeyOf(document.activeElement)
          const agentHtml = visible
            .map(agent => {
              const open = !compactAll && !collapsed.has(agent.agentId)
              const initial = Array.from(agent.name || '?')[0] || '?'
              const rows = open ? `<div class="am-side-sessions">` + agent.sessions.map(sessionRow).join('') + `</div>` : ''
              return (
                `<div class="am-side-agent" data-agent="${escape(agent.agentId)}">` +
                `<button type="button" class="am-side-agent-row${ctxAgentId === agent.agentId ? ' is-selected' : ''}" data-action="toggle-agent" aria-selected="${ctxAgentId === agent.agentId ? 'true' : 'false'}">` +
                `<span class="am-side-agent-chevron${open ? ' is-open' : ''}">${ICON.chevron}</span>` +
                `<span class="am-side-agent-slot">${escape(initial)}</span>` +
                `<span class="am-side-agent-name">${escape(agent.name)}</span>` +
                `<span class="am-side-agent-count">${agent.sessions.length}</span>` +
                `</button>${rows}</div>`
              )
            })
            .join('')
          if (agentHtml === '') {
            list.innerHTML = `<div class="am-side-empty">${escape(t('sideSearchEmpty'))}</div>`
            list.scrollTop = keepScroll
            restoreFocus(list, focusKey)
            return
          }
          list.innerHTML = agentHtml
          list.scrollTop = keepScroll
          restoreFocus(list, focusKey)
        }

        /** The team block is its own section in the sidebar, above the agent list. */
        const ensureTeamsChrome = host => {
          if (host.dataset.chrome === '1') return
          host.dataset.chrome = '1'
          host.innerHTML =
            `<div class="am-side-agents-head">` +
            `<button type="button" class="am-side-agents-title" data-action="panel" title="${escape(t('sidebarPanel'))}">${escape(t('teamProjects'))}</button>` +
            `<span class="am-side-agents-count" title="0">0</span>` +
            `<span class="am-side-agents-actions">` +
            `<button type="button" class="am-side-icon-btn am-side-compact-btn" data-action="compact-teams" aria-pressed="false" title="${escape(t('sideCompactTeams'))}" aria-label="${escape(t('sideCompactTeams'))}">${ICON.compact}</button>` +
            `<button type="button" class="am-side-icon-btn" data-action="view-teams" title="${escape(t('sideView'))}" aria-label="${escape(t('sideView'))}">${ICON.view}</button>` +
            `<button type="button" class="am-side-icon-btn am-side-teams-toggle is-open" data-action="toggle-teams" title="${escape(t('sidebarCollapse'))}" aria-label="${escape(t('sidebarCollapse'))}">${ICON.chevron}</button>` +
            `</span>` +
            `</div>` +
            `<div class="am-side-view am-side-teams-view" hidden>` +
            `<div class="am-side-view-title">${escape(t('sideView'))}</div>` +
            `<button type="button" class="am-side-view-item" data-action="compact-teams-view" aria-pressed="false">${escape(t('sideCompactTeams'))}</button>` +
            `</div>` +
            `<div class="am-side-agents-list"></div>`
        }

        const renderTeams = host => {
          if (host === null || host === undefined) return
          ensureTeamsChrome(host)
          const activeProjects = lastProjects.filter(project => project.status === 'active')
          if (activeProjects.length === 0) {
            host.hidden = true
            return
          }
          host.hidden = false
          host.classList.toggle('is-collapsed', !teamsOpen)
          const toggle = host.querySelector('.am-side-teams-toggle')
          toggle.classList.toggle('is-open', teamsOpen)
          toggle.title = teamsOpen ? t('sidebarCollapse') : t('sidebarExpand')
          const count = host.querySelector('.am-side-agents-count')
          count.textContent = String(activeProjects.length)
          count.title = String(activeProjects.length)
          const hasCollapsedProject = activeProjects.some(project => collapsedProjects.has(project.id))
          const compactButton = host.querySelector('[data-action="compact-teams"]')
          if (compactButton !== null) {
            compactButton.classList.toggle('is-on', teamsCompact)
            compactButton.setAttribute('aria-pressed', teamsCompact ? 'true' : 'false')
            const label = teamsCompact
              ? t('sideCompactTeamsOff')
              : hasCollapsedProject
                ? t('sideExpandAll')
                : t('sideCompactTeams')
            compactButton.title = label
            compactButton.setAttribute('aria-label', label)
          }
          const teamsView = host.querySelector('.am-side-teams-view')
          if (teamsView !== null) {
            teamsView.hidden = !teamsViewOpen
            const viewItem = teamsView.querySelector('[data-action="compact-teams-view"]')
            if (viewItem !== null) {
              viewItem.classList.toggle('is-active', teamsCompact)
              viewItem.setAttribute('aria-pressed', teamsCompact ? 'true' : 'false')
            }
          }
          const list = host.querySelector('.am-side-agents-list')
          const rows = activeProjects.map(project => {
            const open = !collapsedProjects.has(project.id)
            // Compact keeps the project row but never its body: no room line,
            // no members, no session list. The head stays a toggle: clicking it
            // leaves compact mode and opens exactly this project.
            const showBody = open && !teamsCompact
            const room = lastRooms.get(project.roomId)
            const memberHtml = [{ id: project.lead, lead: true }, ...(project.members ?? []).map(id => ({ id, lead: false }))]
              .map(member => {
                const agent = lastAgents.find(item => item.agentId === member.id)
                const name = lastVaultNames.get(member.id) ?? agent?.name ?? member.id
                const sessions = (agent?.sessions ?? []).filter(session => session.archive !== 'strong')
                return (
                  `<div class="am-project-side-member" data-agent="${escape(member.id)}">` +
                  `<span class="am-project-side-star">${member.lead ? '★' : '·'}</span>` +
                  `<span class="am-project-side-name">${escape(name)}</span>` +
                  `<span class="am-project-side-role">${escape(member.lead ? t('teamLead') : t('teamMembers'))}</span>` +
                  `</div>` +
                  `<div class="am-side-sessions">` +
                  sessions
                    .map(session => {
                      // A reset parks the old conversation as weak-archived and
                      // unbound, so it still shows here under its member; mark it
                      // read-only exactly like the agent section does.
                      const weak = session.archive === 'weak'
                      const state =
                        (session.running ? `<span class="am-side-session-dot" title="${escape(t('sideRunning'))}"></span>` : '') +
                        (weak ? `<span class="am-side-session-tag">${escape(t('sideArchived'))}</span>` : '')
                      return (
                        `<button type="button" class="am-side-session${weak ? ' is-weak' : ''}" data-action="open" data-session="${escape(session.sessionId)}" title="${escape(weak ? t('archiveWeakHint') : session.title || '')}">` +
                        `<span class="am-side-session-title">${escape(session.title || t('untitled'))}</span>` +
                        `<span class="am-side-session-meta">${escape(session.workspaceTitle || t('sessionsNoWorkspace'))}</span>` +
                        (state === '' ? '' : `<span class="am-side-session-state">${state}</span>`) +
                        `</button>`
                      )
                    })
                    .join('') +
                  `</div>`
                )
              })
              .join('')
            return (
              `<div class="am-project-side" data-project="${escape(project.id)}">` +
              `<button type="button" class="am-project-side-head" data-action="toggle-project" data-project="${escape(project.id)}" aria-expanded="${showBody ? 'true' : 'false'}">` +
              `<span class="am-project-side-caret${showBody ? ' is-open' : ''}">${ICON.chevron}</span>` +
              `<span class="am-project-side-title">${escape(project.name)}</span>` +
              `<span class="am-side-agent-count">${[{ id: project.lead }, ...(project.members ?? []).map(id => ({ id }))].reduce((sum, member) => sum + (lastAgents.find(item => item.agentId === member.id)?.sessions.length ?? 0), 0)}</span>` +
              `</button>` +
              (showBody ? (room === undefined ? '' : `<div class="am-project-side-room">${escape(t('teamRoom'))}${escape(t('labelSep'))}${escape(room)}</div>`) + memberHtml : '') +
              `</div>`
            )
          })
          const signature = JSON.stringify([
            teamsOpen,
            teamsCompact,
            [...collapsedProjects],
            activeProjects.map(project => [project.id, project.name, project.lead, project.members ?? [], project.roomId, project.tasks?.active, project.tasks?.total]),
            [...lastVaultNames],
            [...lastRooms],
            lastAgents.map(agent => [agent.agentId, agent.sessions.map(session => [session.sessionId, session.title, session.running, session.archive])]),
          ])
          if (signature === host.dataset.stamp) return
          host.dataset.stamp = signature
          const keepScroll = list.scrollTop
          const focusKey = focusKeyOf(document.activeElement)
          list.innerHTML = rows.join('')
          list.scrollTop = keepScroll
          restoreFocus(list, focusKey)
        }

        const renderSections = () => {
          const agentsHost = document.getElementById('am-sidebar-agents')
          if (agentsHost !== null) renderSection(agentsHost)
          const teamsHost = document.getElementById('am-side-teams')
          if (teamsHost !== null) renderTeams(teamsHost)
        }

        /**
         * Where the section goes. DSH renames its own CSS-module classes and can
         * restructure the sidebar between releases (`regionArea` moved once
         * already), and a missed anchor used to be silent: the section never
         * mounted while the stylesheet below still hid every bound conversation,
         * so the conversations disappeared from the whole UI. Each candidate is
         * (anchor to insert before, container to observe).
         */
        const anchorCandidates = () => {
          const out = []
          // 0.2.2 turned the sidebar scroller into a grid with four explicit
          // rows (`4px 1fr 2px` columns, `8px max-content 2px max-content`
          // rows): the panel list owns row 2, the workspace browser row 4, and
          // the row between them is a 2px spacer. A third child of that grid
          // auto-places into a new implicit row BELOW the workspace browser, so
          // the section has to live inside the workspace region's own flex
          // column instead of before it.
          const area = document.querySelector('[class*="regionArea"]')
          if (area !== null) {
            // Never anchor to our own sections: after the first mount they are
            // the region's first children, and using one as `before` moved both
            // blocks on every sync (resetting the team list's scroll).
            out.push({ before: sidebarAnchorOf(area.children), root: area })
          }
          const row = document.querySelector('[data-row-key^="session:"]')
          if (row !== null) {
            let node = row.parentElement
            for (let depth = 0; depth < 4 && node !== null; depth += 1, node = node.parentElement) {
              if (node.parentElement !== null) out.push({ before: null, root: node.parentElement })
            }
          }
          const aside = document.querySelector('aside')
          if (aside !== null) out.push({ before: null, root: aside })
          return out
        }

        const mount = () => {
          const candidates = anchorCandidates()
          if (candidates.length === 0) {
            reportDiag({
              stage: 'mount',
              message: 'no sidebar anchor',
              regionArea: document.querySelector('[class*="regionArea"]') !== null,
              aside: document.querySelector('aside') !== null,
              host: document.getElementById('am-sidebar-agents') !== null,
            })
            return
          }
          const { before: area, root } = candidates[0]
          if (!root) return
          let host = document.getElementById('am-sidebar-agents')
          if (host === null) {
            host = document.createElement('div')
            host.id = 'am-sidebar-agents'
            host.className = 'am-side-agents'
            lastListSignature = ''
            /**
             * The shell hands wheel gestures between the navigation and the
             * section scroller below it. This block now lives inside that
             * section, so a wheel over the list was being spent on the shell's
             * own scroller and the list never moved. Claim the event only while
             * the list still has room in that direction, and let it through at
             * the ends so one gesture continues into the shell list.
             */
            host.addEventListener('wheel', event => {
              const list = event.target instanceof Element ? event.target.closest('.am-side-agents-list') : null
              if (list === null) return
              const delta = event.deltaY
              if (delta === 0) return
              const top = list.scrollTop <= 0
              const bottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1
              if ((delta < 0 && top) || (delta > 0 && bottom)) return
              event.stopPropagation()
            }, { capture: true, passive: true })
            host.addEventListener('click', event => {
              const target = event.target.closest('[data-action]')
              if (target === null) return
              const action = target.getAttribute('data-action')
              if (action === 'panel') {
                const layout = ctx.get('layout')
                if (layout !== undefined && typeof layout.selectPanel === 'function') {
                  try {
                    layout.selectPanel('agent-memory')
                  } catch {
                    /* panel id moved in a newer shell */
                  }
                }
              } else if (action === 'search') {
                searchOpen = true
                viewOpen = false
                renderSection(host)
                const input = host.querySelector('.am-side-search-input')
                if (input !== null) {
                  try {
                    input.focus()
                  } catch {
                    /* focus can be refused while the panel repaints */
                  }
                }
              } else if (action === 'close-search') {
                searchOpen = false
                searchQuery = ''
                const input = host.querySelector('.am-side-search-input')
                if (input !== null) input.value = ''
                renderSection(host)
              } else if (action === 'view') {
                viewOpen = !viewOpen
                renderSection(host)
              } else if (action === 'sort') {
                sortMode = target.getAttribute('data-sort') === 'name' ? 'name' : 'recent'
                viewOpen = false
                savePrefs()
                renderSection(host)
              } else if (action === 'toggle-archived') {
                showArchived = !showArchived
                savePrefs()
                renderSection(host)
              } else if (action === 'compact-all') {
                compactAll = !compactAll
                if (compactAll) collapsed.clear()
                savePrefs()
                renderSection(host)
              } else if (action === 'collapse-all') {
                for (const agent of lastAgents) collapsed.add(agent.agentId)
                for (const project of lastProjects) collapsedProjects.add(project.id)
                compactAll = false
                viewOpen = false
                savePrefs()
                renderSections()
              } else if (action === 'expand-all') {
                collapsed.clear()
                collapsedProjects.clear()
                compactAll = false
                viewOpen = false
                savePrefs()
                renderSections()
              } else if (action === 'add-agent') {
                openCreateAgent()
              } else if (action === 'toggle-section') {
                sectionOpen = !sectionOpen
                savePrefs()
                renderSection(host)
              } else if (action === 'toggle-project') {
                const projectId = target.getAttribute('data-project') ?? ''
                if (projectId === '') return
                if (collapsedProjects.has(projectId)) collapsedProjects.delete(projectId)
                else collapsedProjects.add(projectId)
                renderSections()
              } else if (action === 'toggle-agent') {
                const agentId = target.closest('[data-agent]')?.getAttribute('data-agent') ?? ''
                if (agentId === '') return
                closeContextMenu()
                ctxAgentId = ''
                // Expanding one agent while "agents only" is on should open that
                // agent and keep the rest closed: the switch is global, so it
                // has to yield to a deliberate single-agent action.
                if (compactAll) {
                  compactAll = false
                  collapsed.clear()
                  for (const agent of lastAgents) if (agent.agentId !== agentId) collapsed.add(agent.agentId)
                  savePrefs()
                  renderSection(host)
                  return
                }
                if (collapsed.has(agentId)) collapsed.delete(agentId)
                else collapsed.add(agentId)
                renderSection(host)
              } else if (action === 'open') {
                const sessionId = target.getAttribute('data-session') ?? ''
                const agentId = target.closest('[data-agent]')?.getAttribute('data-agent') ?? ''
                closeContextMenu()
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                  ctxAgentId = ''
                  extendSelection(sessionId, agentId, event)
                  renderSection(host)
                  return
                }
                ctxSelected.clear()
                ctxAgentId = ''
                ctxAnchor = { agentId, sessionId }
                renderSection(host)
                openSession(sessionId)
              }
            })
            host.addEventListener('contextmenu', event => {
              const sessionRow = event.target.closest?.('.am-side-session') ?? null
              const agentRow = event.target.closest?.('.am-side-agent-row') ?? null
              if (sessionRow === null && agentRow === null) {
                // A stray right click inside our own section must not raise the
                // shell's menu for whatever row happens to sit behind it.
                event.preventDefault()
                event.stopPropagation()
                return
              }
              event.preventDefault()
              // The shell owns a context menu for its own session rows; ours is
              // a different row type, so it must not bubble into that one.
              event.stopPropagation()
              closeContextMenu()
              if (sessionRow !== null) {
                const sessionId = sessionRow.getAttribute('data-session') ?? ''
                const agentId = sessionRow.closest('[data-agent]')?.getAttribute('data-agent') ?? ''
                // Right-clicking inside an existing selection keeps it; anywhere
                // else it starts a new one on the row under the cursor.
                if (!ctxSelected.has(sessionId)) {
                  ctxSelected.clear()
                  ctxSelected.add(sessionId)
                }
                ctxAgentId = ''
                ctxAnchor = { agentId, sessionId }
                renderSection(host)
                openSessionMenu(event)
                return
              }
              const agentId = agentRow.closest('[data-agent]')?.getAttribute('data-agent') ?? ''
              if (agentId === '') return
              ctxSelected.clear()
              ctxAgentId = agentId
              ctxAnchor = { agentId: '', sessionId: '' }
              renderSection(host)
              openAgentMenu(event)
            })
          }
          let teamsHost = document.getElementById('am-side-teams')
          if (teamsHost === null) {
            teamsHost = document.createElement('div')
            teamsHost.id = 'am-side-teams'
            teamsHost.className = 'am-side-agents am-side-teams'
            teamsHost.addEventListener('wheel', event => {
              const list = event.target instanceof Element ? event.target.closest('.am-side-agents-list') : null
              if (list === null) return
              const delta = event.deltaY
              if (delta === 0) return
              const top = list.scrollTop <= 0
              const bottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1
              if ((delta < 0 && top) || (delta > 0 && bottom)) return
              event.stopPropagation()
            }, { capture: true, passive: true })
            teamsHost.addEventListener('click', event => {
              const target = event.target.closest?.('[data-action]')
              if (target === null) return
              const action = target.getAttribute('data-action')
              if (action === 'panel') {
                const layout = ctx.get('layout')
                if (layout !== undefined && typeof layout.selectPanel === 'function') {
                  try {
                    layout.selectPanel('agent-memory')
                  } catch {
                    /* panel id moved in a newer shell */
                  }
                }
              } else if (action === 'view-teams') {
                teamsViewOpen = !teamsViewOpen
                renderTeams(teamsHost)
              } else if (action === 'compact-teams') {
                const hasCollapsed = lastProjects.some(project => project.status === 'active' && collapsedProjects.has(project.id))
                if (teamsCompactAction(teamsCompact, hasCollapsed) === 'expand-all') {
                  teamsCompact = false
                  collapsedProjects.clear()
                } else {
                  teamsCompact = true
                }
                teamsViewOpen = false
                savePrefs()
                renderTeams(teamsHost)
              } else if (action === 'compact-teams-view') {
                teamsCompact = !teamsCompact
                if (!teamsCompact) collapsedProjects.clear()
                teamsViewOpen = false
                savePrefs()
                renderTeams(teamsHost)
              } else if (action === 'toggle-teams') {
                teamsOpen = !teamsOpen
                teamsViewOpen = false
                savePrefs()
                renderTeams(teamsHost)
              } else if (action === 'toggle-project') {
                const projectId = target.getAttribute('data-project') ?? ''
                if (projectId === '') return
                if (teamsCompact) {
                  // Leaving compact on a project click: exactly the clicked
                  // project stays open, every other active project collapses.
                  teamsCompact = false
                  collapsedProjects.clear()
                  for (const id of teamsCompactFocus(lastProjects, projectId)) collapsedProjects.add(id)
                  savePrefs()
                  renderTeams(teamsHost)
                  return
                }
                if (collapsedProjects.has(projectId)) collapsedProjects.delete(projectId)
                else collapsedProjects.add(projectId)
                renderTeams(teamsHost)
              } else if (action === 'open') {
                const sessionId = target.getAttribute('data-session') ?? ''
                closeContextMenu()
                if (sessionId !== '') openSession(sessionId)
              }
            })
            // Project/member rows get session-archive menus. A normal
            // conversation row keeps the shared session menu, and anything else
            // inside the section is swallowed so the host menu cannot appear.
            const archiveTeamSessions = async (projectId, memberId = '') => {
              try {
                const payload = await postOp('team.sessions.archive', memberId === '' ? { project: projectId } : { project: projectId, member: memberId })
                const count = Number(payload?.value?.archived ?? 0)
                showToast(t('teamSessionsArchived').replace('{n}', String(count)))
                void sync()
              } catch (error) {
                showToast(`${t('teamSessionsArchiveFailed')}${t('labelSep')}${String(error?.message ?? error)}`, true)
              }
            }
            const archiveProjectSessions = async project => {
              const memberCount = (project.lead ? 1 : 0) + (project.members ?? []).length
              const ok = await askConfirm(
                t('teamSessionsArchiveConfirm').replace('{name}', project.name).replace('{n}', String(memberCount)),
              )
              if (!ok) return
              await archiveTeamSessions(project.id)
            }
            teamsHost.addEventListener('contextmenu', event => {
              event.preventDefault()
              event.stopPropagation()
              const target = event.target
              const sessionRow = target instanceof Element ? target.closest('.am-side-session') : null
              const memberRow = target instanceof Element ? target.closest('.am-project-side-member') : null
              const projectRow = target instanceof Element ? target.closest('.am-project-side') : null
              closeContextMenu()
              if (sessionRow !== null) {
                const sessionId = sessionRow.getAttribute('data-session') ?? ''
                if (sessionId === '') return
                const agentId = sessionRow.closest('[data-agent]')?.getAttribute('data-agent') ?? ''
                ctxSelected.clear()
                ctxSelected.add(sessionId)
                ctxAgentId = ''
                ctxAnchor = { agentId, sessionId }
                openSessionMenu(event)
                return
              }
              if (projectRow === null) return
              const projectId = projectRow.getAttribute('data-project') ?? ''
              const project = lastProjects.find(item => item.id === projectId)
              if (project === undefined) return
              if (memberRow !== null) {
                const memberId = memberRow.getAttribute('data-agent') ?? ''
                if (memberId === '') return
                const memberName = lastVaultNames.get(memberId) ?? lastAgents.find(item => item.agentId === memberId)?.name ?? memberId
                openContextMenu(event, [
                  { head: memberName },
                  {
                    label: t('teamSessionsArchiveMember'),
                    hint: t('teamSessionsArchiveMemberHint'),
                    run: () => void archiveTeamSessions(project.id, memberId),
                  },
                ])
                return
              }
              openContextMenu(event, [
                { head: project.name },
                {
                  label: t('teamSessionsArchiveProject'),
                  hint: t('teamSessionsArchiveProjectHint'),
                  run: () => void archiveProjectSessions(project),
                },
              ])
            })
          }
          // Re-inserting a node resets the scroll of its subtree, so a mount fix
          // triggered by a React re-render also threw the list back to the top.
          // Keep both sections' offsets: the team list used to lose its place
          // because only the agent list was captured here, and the 5s sync moved
          // the team host before renderTeams could read its scrollTop.
          const agentScroll = listScrollTop(host)
          const teamScroll = listScrollTop(teamsHost)
          const place = (node, before) => {
            if (node.parentElement !== root) root.insertBefore(node, before)
            else if (before === null ? root.lastElementChild !== node : node.nextElementSibling !== before) {
              root.insertBefore(node, before)
            }
          }
          place(host, area)
          place(teamsHost, host)
          restoreListScroll(host, agentScroll)
          restoreListScroll(teamsHost, teamScroll)
          renderTeams(teamsHost)
          restoreListScroll(host, agentScroll)
          restoreListScroll(teamsHost, teamScroll)
          if (!layoutReported) {
            layoutReported = true
            const describe = node => {
              if (node === null || node === undefined) return null
              const style = getComputedStyle(node)
              const rect = node.getBoundingClientRect()
              return {
                tag: node.tagName,
                cls: String(node.className ?? '').slice(0, 120),
                display: style.display,
                position: style.position,
                height: Math.round(rect.height),
                width: Math.round(rect.width),
                overflow: style.overflow,
                visibility: style.visibility,
                opacity: style.opacity,
                gridArea: style.gridArea,
              }
            }
            reportDiag({
              stage: 'layout',
              host: describe(host),
              parent: describe(host.parentElement),
              grandparent: describe(host.parentElement?.parentElement ?? null),
            })
          }
          if (observedRoot !== root) {
            observer?.disconnect()
            observedRoot = root
            observer = new MutationObserver(() => {
              const agentScroll = listScrollTop(host)
              const teamScroll = listScrollTop(teamsHost)
              if (!root.contains(host)) root.insertBefore(host, area)
              if (!root.contains(teamsHost)) root.insertBefore(teamsHost, host)
              restoreListScroll(host, agentScroll)
              restoreListScroll(teamsHost, teamScroll)
            })
            observer.observe(root, { childList: true })
          }
        }

        /**
         * Client-side failures used to be swallowed by `catch {}`, which is
         * exactly how a missing sidebar section stayed invisible for a whole
         * release. Report the shape of the DOM along with the error so the host
         * can log it (index/client-diag.jsonl) and the next fix has evidence.
         */
        const reportDiag = payload => {
          try {
            void fetch(`${API}/op`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ op: 'diag.client', args: payload }),
            }).catch(() => {})
          } catch {
            /* diagnostics must never break the UI they describe */
          }
        }

        let syncing = false
        let syncFailures = 0
        let diagLastAt = 0
        const sync = async () => {
          // A slow backend can exceed the 5s interval. Without this guard two
          // rounds overlap and whichever finishes last overwrites the newer
          // lastAgents/lastProjects with an older snapshot.
          if (syncing) return
          syncing = true
          try {
            const payload = await request('/state')
            if (stopped) return
            const state = payload.state
            const applyHiddenRows = agents => {
              // Only hide conversations we are able to list ourselves: an
              // unmounted section plus this stylesheet would remove them from
              // the UI entirely.
              const mounted = document.getElementById('am-sidebar-agents') !== null
              const css = hiddenRowsCss(hiddenBoundSessionIds(agents, state?.hideBoundSessions, mounted))
              if (css === applied) return
              style.textContent = css
              applied = css
            }
            if (state?.capabilities?.bound === true) {
              const boundPayload = await request('/op', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ op: 'bound.list', args: {} }),
              })
              if (stopped) return
              lastAgents = boundPayload.value?.agents ?? []
              try {
                const teamPayload = await request('/op', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ op: 'team.state', args: {} }),
                })
                if (stopped) return
                lastProjects = teamPayload.value?.projects ?? []
                lastVaultNames = new Map((teamPayload.value?.agents ?? []).map(item => [item.id, item.name]))
                lastRooms = new Map((teamPayload.value?.rooms ?? []).map(item => [item.id, item.name]))
              } catch {
                lastProjects = []
                lastVaultNames = new Map()
                lastRooms = new Map()
              }
              mount()
              const host = document.getElementById('am-sidebar-agents')
              if (host !== null) renderSection(host)
              const teamsHost = document.getElementById('am-side-teams')
              if (teamsHost !== null) renderTeams(teamsHost)
              applyHiddenRows(lastAgents)
            } else {
              lastAgents = []
              applyHiddenRows([])
              document.getElementById('am-sidebar-agents')?.remove()
              document.getElementById('am-side-teams')?.remove()
            }
            // A read-only banner for the currently selected archived session.
            const selectedRow = document.querySelector('[data-row-key^="session:"][aria-selected="true"]')
            const selectedId = selectedRow === null ? '' : selectedRow.getAttribute('data-row-key').slice('session:'.length)
            const selectedLevel =
              selectedId === ''
                ? ''
                : lastAgents.flatMap(agent => agent.sessions).find(item => item.sessionId === selectedId)?.archive ?? ''
            let banner = document.getElementById('am-archive-banner')
            if (selectedLevel !== '') {
              bannerSessionId = selectedId
              if (banner === null) {
                banner = document.createElement('div')
                banner.id = 'am-archive-banner'
                banner.className = 'am-archive-banner'
                banner.addEventListener('click', event => {
                  if (event.target.closest('[data-action="unarchive"]') === null) return
                  void request('/op', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ op: 'archive.set', args: { sessionId: bannerSessionId, level: '' } }),
                  })
                    .then(() => {
                      banner.remove()
                      void sync()
                    })
                    .catch(() => {})
                })
                document.body.appendChild(banner)
              }
              if (banner.dataset.level !== selectedLevel) {
                banner.dataset.level = selectedLevel
                banner.innerHTML =
                  `<span>${escape(t('archiveBanner'))}</span>` +
                  `<button type="button" class="am-btn am-btn-sm am-btn-ghost" data-action="unarchive">${escape(t('archiveCancel'))}</button>`
              }
            } else if (banner !== null) {
              banner.remove()
            }
            syncFailures = 0
          } catch (error) {
            /* The API may not be mounted yet — but if it keeps failing, the
               section never appears and nothing else says why. Back off so a
               persistent failure does not write a diag line every 5 seconds. */
            syncFailures += 1
            const now = Date.now()
            if (now - diagLastAt >= diagDelayMs(syncFailures)) {
              diagLastAt = now
              reportDiag({
                stage: 'sync',
                message: String(error?.message ?? error),
                regionArea: document.querySelector('[class*="regionArea"]') !== null,
                aside: document.querySelector('aside') !== null,
                host: document.getElementById('am-sidebar-agents') !== null,
                url: location.href.split('?')[0],
              })
            }
          } finally {
            syncing = false
          }
        }
        void sync()
        const timer = setInterval(() => void sync(), 5000)
        return () => {
          stopped = true
          clearInterval(timer)
          observer?.disconnect()
          style.remove()
          document.getElementById('am-sidebar-agents')?.remove()
          document.getElementById('am-side-teams')?.remove()
          document.getElementById('am-archive-banner')?.remove()
          settleSidebarConfirm(false)
          closeContextMenu()
          window.clearTimeout(ctxToastTimer)
          ctxToast?.remove()
          ctxToast = null
        }
      }, 'agent-memory: hide bound sessions')

      const locale = () => {
        try {
          const snapshot = typeof ctx.locale?.getLocale === 'function' ? ctx.locale.getLocale() : ctx.locale?.getSnapshot?.()
          const value = snapshot?.active ?? ctx.locale?.locale
          return typeof value === 'string' ? value : document.documentElement.lang || 'en'
        } catch {
          return 'en'
        }
      }

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: 'agent-memory', order: 20, label: () => t('nav') },
          props => h(Icon, props),
        ),
      )

      // Rooms get their own sidebar entry next to Agents. The host keys the
      // main slot by this id, so the second registration below renders the same
      // Panel component in rooms-only mode.
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: 'agent-rooms', order: 21, label: () => t('navRooms') },
          props => h(RoomIcon, props),
        ),
      )

      ctx.slots.inject('conversation.hero.options', () =>
        ctx.slots.register(
          { name: 'conversation.hero.options', id: 'agent-memory', order: 10, label: () => t('binding') },
          props => h(HeroAgentPicker, { ...props, t }),
        ),
      )

      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          { name: 'conversation.view', id: 'vault-search', order: 5, label: () => (zhLocale(locale()) ? '检索' : 'Search') },
          props => h(SessionSearch, { ...props, t, getLocale: locale }),
        ),
      )

      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          { name: 'conversation.view', id: 'vault-ledger', order: 6, label: () => (zhLocale(locale()) ? '账本' : 'Ledger') },
          props => h(SessionLedger, { ...props, getLocale: locale }),
        ),
      )

      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: 'agent-memory' }, props =>
          h(Panel, { ...props, t, getLocale: locale, uiWorkspace: () => ctx.get('uiWorkspace') }),
        ),
      )

      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: 'agent-rooms' }, props =>
          h(Panel, { ...props, t, getLocale: locale, uiWorkspace: () => ctx.get('uiWorkspace'), mode: 'rooms' }),
        ),
      )
    }

    /** Small helper so the view can POST ops without the Panel's state plumbing. */
    async function callOp(op, args) {
      const payload = await request('/op', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, args: args ?? {} }),
      })
      return payload?.value
    }

    function zhLocale(value) {
      return String(value ?? '').toLowerCase().startsWith('zh')
    }

    /**
     * Conversation body view: search one session's whole transcript and read its
     * turn map. The rail on the right edge is drawn by the shell and owns no
     * slot, so this is the closest a plugin can get to "find that turn".
     */
    function SessionSearch(props) {
      const { sessionId, getLocale } = props
      const zh = zhLocale(typeof getLocale === 'function' ? getLocale() : '')
      const labels = zh
        ? {
            hint: '在这个会话的全部消息里查找，不受上下文裁剪影响。',
            placeholder: '输入关键词…',
            search: '查找',
            clear: '清空',
            empty: '没有命中。换个词，或者看下面的轮次地图。',
            reading: '读取中…',
            failed: '读取失败',
            round: '第 ',
            roundTail: ' 轮',
            copy: '复制',
            copied: '已复制',
            map: '轮次地图',
            noMap: '这个会话还没有用户消息。',
            stat: (turns, messages) => `${turns} 轮 · ${messages} 条消息`,
          }
        : {
            hint: 'Search every message of this session, past the context cutoff.',
            placeholder: 'Type keywords…',
            search: 'Find',
            clear: 'Clear',
            empty: 'No hit. Try another word, or scan the turn map below.',
            reading: 'Reading…',
            failed: 'Failed to read',
            round: 'Turn ',
            roundTail: '',
            copy: 'Copy',
            copied: 'Copied',
            map: 'Turn map',
            noMap: 'This session has no user message yet.',
            stat: (turns, messages) => `${turns} turns · ${messages} messages`,
          }
      const [query, setQuery] = useState('')
      const [busy, setBusy] = useState(false)
      const [map, setMap] = useState(null)
      const [hits, setHits] = useState(null)
      const [opened, setOpened] = useState(-1)
      const [notice, setNotice] = useState('')
      const [error, setError] = useState('')

      useEffect(() => {
        let alive = true
        setMap(null)
        setHits(null)
        setError('')
        setOpened(-1)
        callOp('session.map', { sessionId })
          .then(value => {
            if (alive) setMap(value)
          })
          .catch(cause => {
            if (alive) setError(String(cause?.message ?? cause))
          })
        return () => {
          alive = false
        }
      }, [sessionId])

      const run = async () => {
        const value = String(query).trim()
        if (value === '') {
          setHits(null)
          return
        }
        setBusy(true)
        setError('')
        try {
          const result = await callOp('session.search', { sessionId, query: value, limit: 40 })
          setHits(result)
          setOpened(-1)
        } catch (cause) {
          setHits(null)
          setError(String(cause?.message ?? cause))
        } finally {
          setBusy(false)
        }
      }

      const copy = async value => {
        try {
          await navigator.clipboard.writeText(value)
        } catch {
          // clipboard unavailable (insecure context) — the text stays selectable
        }
        setNotice(labels.copied)
        window.setTimeout(() => setNotice(''), 1600)
      }

      const onKey = event => {
        if (event.key === 'Enter') void run()
      }

      const style = {
        height: '100%',
        overflowY: 'auto',
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        boxSizing: 'border-box',
      }

      const header = h(
        'div',
        { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
        h('input', {
          className: 'am-input',
          style: { flex: '1 1 220px', minWidth: '0' },
          value: query,
          placeholder: labels.placeholder,
          onChange: event => setQuery(event.target.value),
          onKeyDown: onKey,
        }),
        h(
          'button',
          { className: 'am-btn', type: 'button', onClick: () => void run(), disabled: busy },
          busy ? labels.reading : labels.search,
        ),
        h(
          'button',
          {
            className: 'am-btn',
            type: 'button',
            onClick: () => {
              setQuery('')
              setHits(null)
            },
          },
          labels.clear,
        ),
        notice !== '' ? h('span', { className: 'am-note' }, notice) : null,
      )

      const body = []
      body.push(h('div', { className: 'am-note' }, labels.hint))
      if (error !== '') body.push(h('div', { className: 'am-note', style: { color: 'var(--am-danger, #e5484d)' } }, `${labels.failed}: ${error}`))
      if (map !== null && hits === null) body.push(h('div', { className: 'am-note-dim' }, labels.stat(map.turns.length, map.messages)))

      if (hits !== null) {
        if (hits.results.length === 0) body.push(h('div', { className: 'am-note' }, labels.empty))
        for (const hit of hits.results) {
          const open = opened === hit.seq
          body.push(
            h(
              'div',
              { key: `hit-${hit.seq}`, className: 'am-item' },
              h(
                'div',
                { className: 'am-item-title', style: { cursor: 'pointer' }, onClick: () => setOpened(open ? -1 : hit.seq) },
                `${labels.round}${hit.round}${labels.roundTail} · ${hit.role === 'user' ? (zh ? '用户' : 'user') : zh ? '助手' : 'assistant'}`,
              ),
              h('div', { className: open ? 'am-item-snippet' : 'am-item-snippet' }, open ? hit.text : hit.text.slice(0, 180)),
              open
                ? h(
                    'div',
                    { style: { display: 'flex', gap: '8px', marginTop: '6px' } },
                    h('button', { className: 'am-btn', type: 'button', onClick: () => void copy(hit.text) }, labels.copy),
                  )
                : null,
            ),
          )
        }
      } else if (map !== null) {
        body.push(h('div', { className: 'am-item-title', style: { marginTop: '4px' } }, labels.map))
        if (map.turns.length === 0) body.push(h('div', { className: 'am-note' }, labels.noMap))
        for (const turn of map.turns) {
          body.push(
            h(
              'div',
              { key: `turn-${turn.round}`, className: 'am-item' },
              h('div', { className: 'am-item-meta' }, `${labels.round}${turn.round}${labels.roundTail}`),
              h('div', { className: 'am-item-snippet' }, turn.text),
            ),
          )
        }
      } else if (error === '') {
        body.push(h('div', { className: 'am-note' }, labels.reading))
      }

      return h('div', { style }, header, ...body)
    }

    /** Two-column stat card: the numbers that answer "did compaction help?". */
    function summaryCard(stats, labels) {
      const rows = [
        [labels.attempts, stats.attempts],
        [labels.ok, stats.ok],
        [labels.failedRun, stats.failed],
        [labels.refused, stats.refused],
        [labels.pruned, stats.prunedCount],
        [labels.prunedTokens, stats.prunedTokens],
        [labels.summaryTotal, stats.summaryChars],
        [labels.peakRequest, stats.peakRequestTokens],
      ]
      return h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
            gap: '8px',
            margin: '4px 0',
          },
        },
        ...rows.map(([label, value], index) =>
          h(
            'div',
            {
              key: `stat-${index}`,
              className: 'am-item',
              style: { padding: '8px 10px' },
            },
            h('div', { className: 'am-note-dim', style: { fontSize: '11px' } }, label),
            h('div', { style: { fontSize: '16px', fontWeight: 600 } }, String(value)),
          ),
        ),
      )
    }

    /**
     * Conversation body view: the read-only event ledger of this session. No
     * compaction is intercepted yet — this shows what an accounting pass would
     * have to read, so the takeover can be designed against real data.
     */
    /**
     * Conversation body view: the read-only ledger. The top half is the part
     * that decides cache cost — continuous tail folds (cheap, the prefix stays
     * warm) versus deep folds (rare, reach back past the watermark). The host's
     * own compaction runs and the session event mix sit underneath as ground
     * truth, so the two paths can be compared against what the model really saw.
     */
    function SessionLedger(props) {
      const { sessionId, getLocale } = props
      const zh = zhLocale(typeof getLocale === 'function' ? getLocale() : '')
      const labels = zh
        ? {
            hint: '只读账本：折叠分成两条路径——持续折叠只动尾部，硬折叠越过水印重写，代价完全不同。',
            reading: '读取中…',
            failed: '读取失败',
            records: '条记录',
            empty: '这个会话还没有可读的事件记录。',
            continuous: '持续折叠',
            continuousHint: '尾部小折叠 · 缓存只废尾巴',
            deep: '硬折叠',
            deepHint: '越过水印 · 前缀全部重付',
            archived: '归档',
            last: '最近',
            foldRuns: '次',
            recentFolds: '最近折叠',
            noFolds: '本会话还没有折叠记录。',
            failedFolds: '连续失败',
            types: '事件构成',
            runs: '宿主压缩',
            noCompactions: '这个会话还没有压缩/摘要事件。',
            ok: '成功',
            refused: '被代理拒绝',
            failedRun: '失败',
            summaryChars: '摘要字符',
            peakRequest: '峰值请求',
            summaryTotal: '摘要总字符',
            tokens: 'tokens',
          }
        : {
            hint: 'Read-only ledger: folds split into two paths — continuous folds touch only the tail, deep folds reach past the watermark. Very different costs.',
            reading: 'Reading…',
            failed: 'Failed to read',
            records: 'records',
            empty: 'This session has no readable events yet.',
            continuous: 'Continuous',
            continuousHint: 'tail folds · only the tail of the cache is re-billed',
            deep: 'Deep fold',
            deepHint: 'past the watermark · the whole prefix is re-billed',
            archived: 'archived',
            last: 'last',
            foldRuns: 'runs',
            recentFolds: 'Recent folds',
            noFolds: 'No fold recorded for this session yet.',
            failedFolds: 'consecutive failures',
            types: 'Event mix',
            runs: 'Host compaction',
            noCompactions: 'No compaction or summary event in this session yet.',
            ok: 'ok',
            refused: 'refused by proxy',
            failedRun: 'failed',
            summaryChars: 'summary chars',
            peakRequest: 'peak request',
            summaryTotal: 'summary chars',
            tokens: 'tokens',
          }
      const [data, setData] = useState(null)
      const [error, setError] = useState('')

      useEffect(() => {
        let alive = true
        setData(null)
        setError('')
        callOp('session.context', { sessionId })
          .then(value => {
            if (alive) setData(value)
          })
          .catch(cause => {
            if (alive) setError(String(cause?.message ?? cause))
          })
        return () => {
          alive = false
        }
      }, [sessionId])

      const accent = 'var(--am-accent, #4d6bfe)'
      const warn = 'var(--am-warn, #f5a524)'
      const danger = 'var(--am-danger, #e5484d)'
      const number = value => Number(value || 0).toLocaleString()
      const clock = value => {
        if (typeof value !== 'string' || value === '') return ''
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? value.slice(11, 19) : date.toLocaleTimeString(undefined, { hour12: false })
      }
      const pill = (text, color) =>
        h(
          'span',
          {
            style: {
              fontSize: '11px',
              lineHeight: '18px',
              padding: '0 8px',
              borderRadius: '9px',
              border: `1px solid ${color}`,
              color,
              whiteSpace: 'nowrap',
            },
          },
          text,
        )
      const statCard = (title, hint, count, tokens, lastAt, color) =>
        h(
          'div',
          {
            className: 'am-item',
            style: { flex: '1 1 220px', minWidth: '180px', padding: '12px 14px', borderLeft: `3px solid ${color}` },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('span', { style: { fontSize: '13px', fontWeight: 600 } }, title),
            pill(labels.foldRuns, color),
          ),
          h('div', { style: { fontSize: '26px', fontWeight: 700, lineHeight: '1.25', margin: '4px 0 2px' } }, number(count)),
          h('div', { className: 'am-note-dim', style: { fontSize: '11px' } }, hint),
          h('div', { className: 'am-note-dim', style: { fontSize: '12px', marginTop: '6px' } }, `${labels.archived} ${number(tokens)} ${labels.tokens}`),
          lastAt === '' ? null : h('div', { className: 'am-note-dim', style: { fontSize: '11px' } }, `${labels.last} ${clock(lastAt)}`),
        )

      const style = {
        height: '100%',
        overflowY: 'auto',
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        boxSizing: 'border-box',
      }
      const body = [h('div', { className: 'am-note' }, labels.hint)]
      if (error !== '') {
        body.push(h('div', { className: 'am-note', style: { color: danger } }, `${labels.failed}: ${error}`))
      } else if (data === null) {
        body.push(h('div', { className: 'am-note' }, labels.reading))
      } else if (data.available !== true || data.records === 0) {
        body.push(h('div', { className: 'am-note' }, labels.empty))
      } else {
        const folds = data.folds ?? null
        const stats = data.stats ?? {}
        body.push(
          h(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { className: 'am-note-dim', style: { fontSize: '12px' } }, `${number(data.records)} ${labels.records}`),
            stats.peakRequestTokens > 0 ? pill(`${labels.peakRequest} ${number(stats.peakRequestTokens)}`, warn) : null,
            stats.summaryChars > 0 ? pill(`${labels.summaryTotal} ${number(stats.summaryChars)}`, accent) : null,
            stats.prunedCount > 0 ? pill(`${labels.types} · prune ${number(stats.prunedCount)}`, accent) : null,
          ),
        )
        if (folds !== null) {
          if (folds.alert !== null && folds.alert !== undefined) {
            body.push(
              h(
                'div',
                {
                  className: 'am-item',
                  style: { borderLeft: `3px solid ${danger}`, padding: '10px 12px', color: danger, fontSize: '12px' },
                },
                `${labels.failedFolds}: ${folds.alert.count} · ${String(folds.alert.error ?? '').slice(0, 200) || folds.alert.kind}`,
              ),
            )
          }
          body.push(
            h(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              statCard(labels.continuous, labels.continuousHint, folds.continuous.count, folds.continuous.tokens, folds.continuous.lastAt, accent),
              statCard(labels.deep, labels.deepHint, folds.deep.count, folds.deep.tokens, folds.deep.lastAt, danger),
            ),
          )
          body.push(h('div', { className: 'am-item-title', style: { marginTop: '6px' } }, labels.recentFolds))
          if (folds.recent.length === 0) {
            body.push(h('div', { className: 'am-note' }, labels.noFolds))
          } else {
            for (const [index, run] of [...folds.recent].reverse().slice(0, 8).entries()) {
              const color = run.ok !== true ? danger : run.deep ? danger : accent
              body.push(
                h(
                  'div',
                  { key: `fold-${index}-${run.at}`, style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' } },
                  h('span', { className: 'am-note-dim', style: { fontVariantNumeric: 'tabular-nums', minWidth: '62px' } }, clock(run.at)),
                  pill(run.ok !== true ? labels.failedRun : run.deep ? labels.deep : labels.continuous, color),
                  h('span', { className: 'am-note-dim', style: { fontSize: '11px' } }, `${number(run.nodes)} ${zh ? '节点' : 'nodes'} · ${number(run.tokens)} ${labels.tokens}`),
                  run.ms > 0 ? h('span', { className: 'am-note-dim', style: { fontSize: '11px', opacity: 0.7 } }, `${run.ms}ms`) : null,
                  run.ok !== true && run.error !== '' ? h('span', { style: { color: danger, fontSize: '11px' } }, run.error.slice(0, 120)) : null,
                ),
              )
            }
          }
        }
        body.push(h('div', { className: 'am-item-title', style: { marginTop: '6px' } }, labels.types))
        const top = data.types.slice(0, 10)
        const max = top.reduce((value, item) => Math.max(value, item.count), 1)
        for (const item of top) {
          body.push(
            h(
              'div',
              { key: `type-${item.type}`, style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('span', { style: { minWidth: '150px', fontSize: '12px', opacity: 0.85 } }, item.type),
              h('span', { style: { flex: 1, height: '8px', borderRadius: '4px', background: 'var(--am-bg-soft, rgba(127,127,127,.12))', overflow: 'hidden' } },
                h('span', { style: { display: 'block', height: '100%', width: `${Math.max(2, Math.round((item.count / max) * 100))}%`, background: accent, opacity: 0.75 } })),
              h('span', { className: 'am-note-dim', style: { fontSize: '12px', minWidth: '46px', textAlign: 'end' } }, number(item.count)),
            ),
          )
        }
        body.push(h('div', { className: 'am-item-title', style: { marginTop: '6px' } }, labels.runs))
        if (data.runs.length === 0) {
          body.push(h('div', { className: 'am-note' }, labels.noCompactions))
        } else {
          for (const run of data.runs) {
            const okRun = run.ok === true
            const refused = run.reason === 'refused-by-proxy'
            const color = okRun ? accent : danger
            body.push(
              h(
                'div',
                { key: `run-${run.compactionId}`, className: 'am-item', style: { padding: '8px 10px', borderLeft: `3px solid ${color}` } },
                h(
                  'div',
                  { className: 'am-item-meta', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
                  pill(okRun ? labels.ok : refused ? labels.refused : labels.failedRun, color),
                  `turn ${run.turn} · ${clock(run.startedAt)} · ${run.durationMs}ms`,
                ),
                run.summaryChars > 0
                  ? h('div', { className: 'am-item-snippet' }, `${labels.summaryChars}: ${number(run.summaryChars)}`)
                  : h('div', { className: 'am-item-snippet am-note-dim' }, String(run.reason || '').slice(0, 220)),
              ),
            )
          }
        }
      }
      return h('div', { style }, body)
    }

    // `uiWorkspace` is a client service: cordis only resolves a service from a
    // fiber that injects it. Without this entry `ctx.get('uiWorkspace')` throws
    // and both the auto-switch poll and the panel's `uiWorkspace` prop fall into
    // their catch blocks — so the switch never happens at all.
    return { inject: ['slots', 'locale', 'uiWorkspace'], name: 'agent-memory', apply }
  },
})
