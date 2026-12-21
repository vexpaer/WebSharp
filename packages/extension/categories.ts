import {
  FolderOpen,
  SquareTerminal,
  AppWindow,
  Monitor,
  Activity,
  FolderSearch,
  Clock3,
  Globe,
} from "lucide-react";
import type { FileSelection } from "../web-sdk/types";

export type Translate = (en: string, zh: string) => string;
export const categories = {
  files: {
    Icon: FolderOpen,
    title: ["Files and folders", "文件与文件夹"],
    help: [
      "The site asks before you choose. Always remembers the access you allow. You still choose each item for the current page.",
      "先确认网站能做什么，再选择文件或文件夹。「始终允许」只记住访问方式，每次仍由你选择，范围仅对当前页面有效。",
    ],
    option: ["selected", "Only selected items", "仅限所选项目"],
    effect: [
      "Ask before the first selection. Block requests for other paths, monitoring, moving and deleting.",
      "首次选择前仍会询问。拦截其他路径、监视、移动和删除请求。",
    ],
  },
  monitor: {
    Icon: FolderSearch,
    title: ["File monitoring", "文件活动监控"],
    help: [
      "Receive file names when items change. File access must be on and set to Ask when needed. Blocking stops active watches.",
      "文件发生变化时，网站能收到文件名。需要开启「文件与文件夹」并设为「按需询问」。关闭监控会停止现有监听。",
    ],
  },
  terminal: {
    Icon: SquareTerminal,
    title: ["Terminal", "终端"],
    help: [
      "PowerShell, CMD, Bash and WSL can access files and the network. You can remember a terminal. Single commands ask each time.",
      "PowerShell、CMD、Bash 和 WSL 能读写项目外的文件和联网。交互终端可记住授权，单条命令每次询问。",
    ],
  },
  programs: {
    Icon: AppWindow,
    title: ["Run applications", "运行应用程序"],
    help: [
      "Programs and services run as you and may access files and the network. Each launch needs your approval.",
      "包括本机程序和自定义服务。每次启动都需同意，可用你的身份读写文件和联网。",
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
      "Manage requests sent through Positron by address and method. Browser requests and programs you run have their own network access.",
      "按地址和请求方式管理通过 Positron 发出的网络请求。此开关不限制网页自行联网或已授权程序的网络访问。",
    ],
  },
  system: {
    Icon: Monitor,
    title: ["System information", "系统信息"],
    help: [
      "Inspect device activity, operating system and installed tools.",
      "查看电脑负载、系统版本和已安装的开发工具。",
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
export const groups = Object.keys(categories) as Category[];
export function categoryName(group: Category, t: Translate) {
  const [en, zh] = categories[group].title;
  return t(en, zh);
}

// Use the same scope names in the trusted prompt and the permission center.
export function selectionLabel({ kind, access }: FileSelection, t: Translate) {
  if (access === "create")
    return t("Create files in a folder you choose", "在所选文件夹中新建文件");
  if (kind === "directory")
    return access === "readwrite"
      ? t(
          "Read and edit files in the selected folder and subfolders",
          "读写所选文件夹和子文件夹中的文件",
        )
      : t(
          "Read files in the selected folder and subfolders",
          "读取所选文件夹和子文件夹中的文件",
        );
  return access === "readwrite"
    ? t("Read and edit selected files", "读取和编辑所选文件")
    : t("Read selected files", "读取所选文件");
}
