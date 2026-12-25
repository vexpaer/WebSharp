import {
  FolderOpen,
  SquareTerminal,
  AppWindow,
  Monitor,
  Activity,
  FolderSearch,
  Clock3,
  Globe,
  Shield,
} from "lucide-react";

export type Translate = (en: string, zh: string) => string;

export const localAccessMeta = {
  Icon: Shield,
  title: ["Local access", "本地访问权限"],
  help: [
    "Sets the shared boundary for both file operations and program execution. Sandboxed mode is the default; choosing a folder from No access enters Sandboxed mode automatically.",
    "统一约束文件操作与程序运行的本地边界。默认处于沙箱模式；无权限状态下主动选择目录将直接进入沙箱模式。",
  ],
  tiers: {
    none: {
      label: ["No access", "禁止访问"],
      short: ["No access", "禁止访问"],
      help: [
        "No workspace directory, file access, or local program execution. Picking a folder enters Sandboxed mode.",
        "不分配工作目录，禁止访问文件和运行程序（选择目录可直接进入沙箱）。",
      ],
    },
    sandbox: {
      label: ["Sandboxed (Recommended)", "沙箱访问（推荐）"],
      short: ["Sandboxed", "沙箱访问"],
      help: [
        "Files and programs stay confined to the approved workspace folder and user-selected folders.",
        "文件操作与程序运行均严格限制在专属工作目录与已选目录内。",
      ],
    },
    global: {
      label: ["Global access ⚠️", "全局访问 ⚠️"],
      short: ["Global ⚠️", "全局访问 ⚠️"],
      help: [
        "Sensitive permission: disables the sandbox so the site can access arbitrary files and run programs with your full system privileges.",
        "敏感权限：关闭沙箱隔离，允许访问任意本地文件并以你的完整系统权限运行程序。",
      ],
    },
  },
} as const;

export const categories = {
  files: {
    Icon: FolderOpen,
    title: ["Files and folders", "文件与文件夹"],
    help: [
      "Default sandbox workspace storage requires your approval before creation. Choosing a folder via the picker grants access to that folder directly without an extra prompt.",
      "默认沙箱工作目录需经你批准才会分配。通过目录选择器主动选择文件夹时，选择即授权，无需二次确认。",
    ],
    option: ["selected", "Only selected items", "仅限所选项目"],
    effect: [
      "Only user-selected files and folders are accessible. Blocks default workspace storage and monitoring.",
      "仅允许访问用户主动选择的文件或目录，拦截默认工作目录与文件监控。",
    ],
  },
  monitor: {
    Icon: FolderSearch,
    title: ["File monitoring", "文件活动监控"],
    help: [
      "Receive file names when items change inside allowed locations. Requires local access and Files and folders set to Ask when needed.",
      "文件发生变化时，网站能收到文件名。需要允许本地访问并将「文件与文件夹」设为「按需询问」。关闭监控会停止现有监听。",
    ],
  },
  terminal: {
    Icon: SquareTerminal,
    title: ["Terminal", "终端"],
    help: [
      "Controls whether this site can open terminals or run shell commands. Where they can run and what files they can touch is governed by Local access.",
      "独立控制网站能否使用终端或运行命令；终端能在哪里运行、能影响哪些资源由「本地访问权限」决定。",
    ],
  },
  programs: {
    Icon: AppWindow,
    title: ["Run applications", "运行应用程序"],
    help: [
      "Controls whether this site can launch native programs or services. Their isolation boundary is governed by Local access.",
      "独立控制网站能否启动本机程序或服务；程序运行的沙箱边界由「本地访问权限」决定。",
    ],
  },
  background: {
    Icon: Clock3,
    title: ["Background activity", "后台运行"],
    help: [
      "Let a site ask to keep tasks running after its page closes. Approval is combined with the launch prompt. Turning this off stops this site's persistent tasks.",
      "网站可申请在关页后继续运行任务。启动时一并确认。关闭此权限会停止该网站的后台任务。",
    ],
  },
  network: {
    Icon: Globe,
    title: ["Network connections", "网络连接"],
    help: [
      "Manage requests sent through Web# by address and method. Browser requests and programs you run have their own network access.",
      "按地址和请求方式管理通过 Web# 发出的网络请求。此开关不限制网页自行联网或已授权程序的网络访问。",
    ],
  },
  system: {
    Icon: Monitor,
    title: ["System information", "系统信息"],
    help: [
      "View system information, device activity or the location of a specific program.",
      "查看电脑负载、系统版本或指定程序的安装位置。",
    ],
    option: ["metrics", "Allow device activity", "允许查看电脑负载"],
    effect: [
      "Share CPU, memory and GPU usage. Other requests still need approval.",
      "自动共享处理器、内存和显卡使用情况。其他信息仍需询问。",
    ],
  },
  tasks: {
    Icon: Activity,
    title: ["Task management", "任务管理"],
    help: [
      "View this site's task list and manage earlier tasks. Jobs started on this page use the original launch permission.",
      "查看本站任务列表，管理之前的任务。当前页面启动的任务沿用启动时的授权。",
    ],
    option: ["list", "Allow task lists", "允许查看任务列表"],
    effect: [
      "Share this site's job and service lists. Managing earlier tasks still needs approval.",
      "自动共享本站任务和服务列表。操作之前的任务仍需询问。",
    ],
  },
} as const;
export type Category = keyof typeof categories;
export type PermissionGroup = Category | "localAccess";
export const groups = Object.keys(categories) as Category[];
export function categoryName(group: PermissionGroup, t: Translate) {
  if (group === "localAccess") {
    const [en, zh] = localAccessMeta.title;
    return t(en, zh);
  }
  const [en, zh] = categories[group].title;
  return t(en, zh);
}
