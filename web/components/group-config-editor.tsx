"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardHeader, CardTitle, CardBody } from "@/components/ui/card";
import { Tabs } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import {
  apiFetch,
  ApiError,
  deleteOldProfileCheckLogs,
  fetchProfileCheckLogs,
} from "@/lib/api";
import { isGroupConfigRevision, type GroupConfigRevision } from "@/lib/group-config";
import { fetchModelOptions } from "@/lib/model-picker";
import {
  formatArrayValue,
  getPathValue,
  hasPath,
  parseArrayValue,
  setPath,
} from "@/lib/policy";
import type {
  AuditEntry,
  GuardPolicy,
  Group,
  KeywordReplyRule,
  ProfileCheckLog,
} from "@/lib/types";
import { useToast } from "@/components/providers";
import { useDirtyGuard, useDirtyNavigation } from "@/components/dirty-guard";
import { ScheduledMessagesEditor } from "@/components/scheduled-messages-editor";
import { JoinProtectionEditor } from "@/components/join-protection-editor";
import { GroupExemptUsers } from "@/components/group-exempt-users";
import { DualCaptchaAvailability } from "@/components/dual-captcha-availability";
import { Save, ChevronDown, ChevronRight } from "lucide-react";

type FieldKind =
  | "switch"
  | "text"
  | "number"
  | "textarea"
  | "username-list"
  | "readonly-number"
  | "select"
  | "template"
  | "model-ref"
  | "model-ref-list";

type FieldDescriptor = {
  path: string[];
  label: string;
  description: string;
  kind: FieldKind;
  tab: string;
  placeholder?: string;
  options?: Array<{ label: string; value: string }>;
};

export type LLMModelOption = {
  label: string;
  value: string;
};

export const fieldDescriptors: FieldDescriptor[] = [
  // ===== Verify =====
  {
    tab: "verify",
    path: ["verify", "enabled"],
    label: "启用验证",
    description: "新成员进群是否需要验证",
    kind: "switch",
  },
  {
    tab: "verify",
    path: ["verify", "method"],
    label: "验证方式",
    description: "选择人机验证方式",
    kind: "select",
    options: [
      { label: "按钮点击（+3秒延迟）", value: "button" },
      { label: "算术题四选一", value: "math" },
      { label: "算术题（图片防 OCR）", value: "math_image" },
      { label: "Emoji 四选一", value: "random" },
      { label: "Cloudflare Turnstile", value: "turnstile" },
      { label: "Turnstile + hCaptcha 双重验证", value: "turnstile_hcaptcha" },
    ],
  },
  {
    tab: "verify",
    path: ["verify", "timeout_seconds"],
    label: "超时时长 (秒)",
    description: "超过后按失败动作处理",
    kind: "number",
  },
  {
    tab: "verify",
    path: ["verify", "fail_action"],
    label: "超时动作",
    description: "验证失败/超时如何处理",
    kind: "select",
    options: [
      { label: "踢出 (Kick)", value: "kick" },
      { label: "封禁 (Ban)", value: "ban" },
      { label: "永久禁言", value: "mute_permanent" },
    ],
  },
  {
    tab: "verify",
    path: ["verify", "delete_join_message"],
    label: "删除进群提示",
    description: "自动删除系统进群消息",
    kind: "switch",
  },
  {
    tab: "verify",
    path: ["verify", "welcome_message", "enabled"],
    label: "启用欢迎语",
    description: "验证通过后发送欢迎消息",
    kind: "switch",
  },
  {
    tab: "verify",
    path: ["verify", "welcome_message", "template"],
    label: "欢迎语模板",
    description:
      "支持变量：{user_mention} {user_name} {group_title} {rules_link} {admin_list} {date} {time}",
    kind: "template",
    placeholder: "🎉 欢迎 {user_mention} 加入 {group_title}！",
  },
  {
    tab: "verify",
    path: ["verify", "welcome_message", "rules_link"],
    label: "群规链接",
    description: "模板中 {rules_link} 变量的值",
    kind: "text",
  },
  {
    tab: "verify",
    path: ["verify", "welcome_message", "delete_after_seconds"],
    label: "欢迎语自动删除 (秒)",
    description: "0 表示不删除",
    kind: "number",
  },
  {
    tab: "verify",
    path: ["verify", "welcome_message", "parse_mode"],
    label: "欢迎语解析模式",
    description: "消息格式：HTML / MarkdownV2 / Markdown",
    kind: "select",
    options: [
      { value: "markdownv2", label: "MarkdownV2" },
      { value: "html", label: "HTML" },
      { value: "markdown", label: "Markdown (legacy)" },
    ],
  },
  {
    tab: "verify",
    path: ["verify", "check_profile"],
    label: "检查用户简介",
    description: "检查用户 Bio（简介）中的敏感词",
    kind: "switch",
  },
  {
    tab: "verify",
    path: ["verify", "profile_check_mode"],
    label: "资料审核方式",
    description: "检查新用户简介的方式",
    kind: "select",
    options: [
      { value: "off", label: "不检查" },
      { value: "keyword", label: "关键词黑名单（默认）" },
      { value: "ai", label: "AI 自动判定" },
    ],
  },
  {
    tab: "verify",
    path: ["verify", "profile_blacklist"],
    label: "资料黑名单",
    description: "一行一条，或用逗号分隔敏感词",
    kind: "textarea",
  },

  // ===== Filter =====
  {
    tab: "filter",
    path: ["filter", "keywords", "enabled"],
    label: "关键词过滤",
    description: "命中关键词触发动作",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "keywords", "list"],
    label: "关键词列表",
    description: "一行一个，或用逗号分隔",
    kind: "textarea",
  },
  {
    tab: "filter",
    path: ["filter", "keywords", "action"],
    label: "关键词动作",
    description: "",
    kind: "select",
    options: [
      { label: "删除", value: "delete" },
      { label: "删除 + 警告", value: "delete_warn" },
      { label: "删除 + 禁言", value: "delete_mute" },
      { label: "删除 + 封禁", value: "delete_ban" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "keywords", "case_sensitive"],
    label: "区分大小写",
    description: "",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "regex", "enabled"],
    label: "正则过滤",
    description: "",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "regex", "patterns"],
    label: "正则规则",
    description: "一行一条，或用逗号分隔",
    kind: "textarea",
  },
  {
    tab: "filter",
    path: ["filter", "regex", "action"],
    label: "正则动作",
    description: "",
    kind: "select",
    options: [
      { label: "删除", value: "delete" },
      { label: "删除 + 警告", value: "delete_warn" },
      { label: "删除 + 禁言", value: "delete_mute" },
      { label: "删除 + 封禁", value: "delete_ban" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "links", "enabled"],
    label: "链接过滤",
    description: "只允许白名单内的链接",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "links", "whitelist"],
    label: "链接白名单",
    description: "一行一个，或用逗号分隔域名",
    kind: "textarea",
  },
  {
    tab: "filter",
    path: ["filter", "links", "action"],
    label: "链接动作",
    description: "",
    kind: "select",
    options: [
      { label: "删除", value: "delete" },
      { label: "删除 + 警告", value: "delete_warn" },
      { label: "删除 + 禁言", value: "delete_mute" },
      { label: "删除 + 封禁", value: "delete_ban" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "links", "exempt_admins"],
    label: "豁免管理员",
    description: "管理员发链接不触发",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "non_text_messages"],
    label: "非文字消息策略",
    description: "名片/贴纸/GIF/图片等如何处理",
    kind: "select",
    options: [
      { value: "off", label: "不处理" },
      { value: "delete", label: "直接删除" },
      { value: "delete_warn", label: "删除并警告" },
      { value: "ai_review", label: "交给 AI 判定（推荐）" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "other_bots_action"],
    label: "其他 Bot 入群策略",
    description:
      "默认 audit：非白名单 Bot 入群后进入 AI 审核；kick/ban 为自动移出/封禁；off 为不处理。",
    kind: "select",
    options: [
      { value: "audit", label: "进入 AI 审核（推荐）" },
      { value: "kick", label: "自动移出" },
      { value: "ban", label: "自动封禁" },
      { value: "off", label: "不处理" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "bot_whitelist"],
    label: "Bot 白名单",
    description:
      "一行一个 Bot 用户名，支持 @foo 或 foo；后端保存时会统一去 @、小写。",
    kind: "username-list",
  },
  {
    tab: "filter",
    path: ["filter", "ban_bot_inviter_on_violation"],
    label: "Bot 违规时封禁邀请人",
    description:
      "Bot 允许入群并进入未毕业观察；仅当该 Bot 后续违规触发处罚且能识别明确邀请人时，才封禁邀请人并群内播报。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "ban_sender_chats"],
    label: "杀皮套人",
    description: "拦截频道马甲身份发言（本群匿名管理与关联通知频道自动豁免）",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "sender_chats_action"],
    label: "杀皮套人动作",
    description: "选择仅删除频道马甲消息，还是删除并拉黑该频道身份",
    kind: "select",
    options: [
      { label: "仅删除消息（不拉黑）", value: "delete" },
      { label: "删除并封禁频道身份", value: "delete_ban" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "usernames", "enabled"],
    label: "用户名黑名单",
    description: "",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "usernames", "blacklist"],
    label: "黑名单列表",
    description: "一行一个，或用逗号分隔词",
    kind: "textarea",
  },
  {
    tab: "filter",
    path: ["filter", "usernames", "action"],
    label: "用户名动作",
    description: "",
    kind: "select",
    options: [
      { label: "删除", value: "delete" },
      { label: "删除 + 警告", value: "delete_warn" },
      { label: "删除 + 禁言", value: "delete_mute" },
      { label: "删除 + 封禁", value: "delete_ban" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "require_username", "enabled"],
    label: "强制设置用户名",
    description:
      "发言时若未设置 Telegram @用户名，自动删除发言并临时禁言，同时发送『☑️ 自助解禁』按钮，设置用户名后点击即可解除。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "require_username", "scope"],
    label: "作用范围",
    description: "选择仅对未毕业新人（new/suspicious）生效，还是对全群非管理员成员生效。",
    kind: "select",
    options: [
      { label: "仅未毕业新成员（new / suspicious）", value: "ungraduated" },
      { label: "全群非管理员成员", value: "all" },
    ],
  },
  {
    tab: "filter",
    path: ["filter", "require_username", "mute_seconds"],
    label: "禁言时长 (秒)",
    description: "默认 600 秒（10 分钟），范围 60–86400 秒。",
    kind: "number",
  },
  {
    tab: "filter",
    path: ["filter", "require_username", "auto_delete_seconds"],
    label: "提示消息自删 (秒)",
    description: "0 表示不自动删除；默认 180 秒，用户自助解禁成功后也会立即删除提示。",
    kind: "number",
  },
  {
    tab: "filter",
    path: ["filter", "deleted_account", "enabled"],
    label: "封禁 Deleted Account",
    description:
      "显示名或用户名标准化后包含 Deleted Account 时，立即删除消息并永久封禁；管理员不豁免。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "enabled"],
    label: "未毕业用户限制",
    description:
      "对 new/suspicious 用户启用发言和邀请限制；媒体与邀请优先用 Telegram 权限限制，消息/事件后处理作为兜底，均不计警告。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "no_links"],
    label: "链接删除兜底",
    description: "Telegram 无法按用户单独禁止链接；未毕业用户发链接时删除，不计警告。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "no_forwards"],
    label: "转发删除兜底",
    description: "Telegram 无法按用户单独禁止转发；未毕业用户转发时删除，不计警告。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "no_media"],
    label: "媒体权限限制",
    description:
      "优先 restrict 禁止照片、视频、文件、音频、语音、贴纸、动画、poll 等；漏网媒体删除，不计警告。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "no_invites"],
    label: "禁止邀请成员",
    description:
      "优先通过 Telegram member permissions 禁止 new/suspicious 用户邀请成员；若事件漏网，仍删除入群服务消息并移除被邀请成员。",
    kind: "switch",
  },
  {
    tab: "filter",
    path: ["filter", "new_user", "max_messages_per_minute"],
    label: "每分钟消息上限",
    description: "0 表示不限制；大于 0 时按未毕业用户单独计数。",
    kind: "number",
  },

  // ===== Warnings =====
  {
    tab: "warnings",
    path: ["warnings", "enabled"],
    label: "启用警告系统",
    description: "累积警告并升级处理",
    kind: "switch",
  },
  {
    tab: "warnings",
    path: ["warnings", "max_warns"],
    label: "最大警告数",
    description: "达到后触发升级动作",
    kind: "number",
  },
  {
    tab: "warnings",
    path: ["warnings", "action_at_max"],
    label: "升级动作",
    description: "",
    kind: "select",
    options: [
      { label: "踢出", value: "kick" },
      { label: "封禁", value: "ban" },
      { label: "禁言 5 分钟", value: "mute_5m" },
      { label: "禁言 1 小时", value: "mute_1h" },
    ],
  },
  {
    tab: "warnings",
    path: ["warnings", "decay_days"],
    label: "衰减天数",
    description: "警告多久后自动过期",
    kind: "number",
  },

  // ===== Anti-spam =====
  {
    tab: "anti-spam",
    path: ["anti_spam", "cas_enabled"],
    label: "CAS 联动",
    description: "新成员查询 Combot Anti-Spam",
    kind: "switch",
  },
  {
    tab: "anti-spam",
    path: ["anti_spam", "rate_limit", "enabled"],
    label: "速率限制",
    description: "",
    kind: "switch",
  },
  {
    tab: "anti-spam",
    path: ["anti_spam", "rate_limit", "messages_per_10s"],
    label: "每 10 秒消息数",
    description: "",
    kind: "number",
  },
  {
    tab: "anti-spam",
    path: ["anti_spam", "rate_limit", "action"],
    label: "超速动作",
    description: "达到限速阈值后执行",
    kind: "select",
    options: [
      { label: "删除", value: "delete" },
      { label: "删除 + 警告", value: "delete_warn" },
      { label: "删除 + 禁言 5 分钟", value: "mute_5m" },
      { label: "删除 + 禁言 1 小时", value: "mute_1h" },
      { label: "删除 + 封禁", value: "delete_ban" },
    ],
  },

  // ===== Logging =====
  {
    tab: "logging",
    path: ["logging", "log_chat_id"],
    label: "日志群 Chat ID",
    description: "违规事件推送到此群，留空关闭",
    kind: "number",
  },

  // ===== AI =====
  {
    tab: "ai",
    path: ["ai", "enabled"],
    label: "启用 AI 审核",
    description: "过滤器未命中时交由 AI 判定",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "image_moderation_enabled"],
    label: "启用图片审核",
    description: "下载图片并交给视觉模型审核，会增加 AI 调用量",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "video_moderation_enabled"],
    label: "启用视频审核",
    description: "对未毕业用户的视频/GIF 抽帧后交给视觉模型审核（默认关，灰度开）",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "include_video_note"],
    label: "审核圆形短视频（VideoNote）",
    description: "审查价值低、成本高，默认关闭",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "video_max_bytes"],
    label: "视频最大体积 (字节)",
    description: "超过则跳过抽帧。Telegram Bot API 上限约 20 MB = 20971520",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "video_max_duration_sec"],
    label: "视频最大时长 (秒)",
    description: "超过则跳过抽帧",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "video_frame_count"],
    label: "抽帧张数",
    description: "建议 1-3，GIF 自动覆盖为 1",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "video_concurrency"],
    label: "并发抽帧上限",
    description: "同时进行的视频抽帧数。建议 2-4",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "primary_model_ref"],
    label: "主模型（新）",
    description: "从模型注册表选择，格式 provider:model",
    kind: "model-ref",
  },
  {
    tab: "ai",
    path: ["ai", "fallback_model_refs"],
    label: "Fallback 链（新）",
    description: "可多选并排序，格式 provider:model",
    kind: "model-ref-list",
  },
  {
    tab: "ai",
    path: ["ai", "auto_degrade"],
    label: "自动降级不健康模型",
    description: "探活判定不健康时自动跳过",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "temperature"],
    label: "Temperature",
    description: "建议 0-0.3",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "timeout_ms"],
    label: "请求超时 (ms)",
    description: "",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "max_retries"],
    label: "最大重试",
    description: "",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "graduate_after_messages"],
    label: "毕业 clean 消息数",
    description: "未毕业用户必须通过 AI 审核的 clean 消息数，默认 5。",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "graduate_after_days"],
    label: "毕业天数（已废弃）",
    description:
      "兼容旧配置保留；当前毕业只看 AI clean 消息数，不再按天数自动 trusted。",
    kind: "readonly-number",
  },
  {
    tab: "ai",
    path: ["ai", "per_user_daily_limit"],
    label: "每用户日上限",
    description: "",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "skip_messages_shorter_than"],
    label: "短消息跳过",
    description: "少于此长度不送 AI",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "batch_window_ms"],
    label: "合批窗口 (ms)",
    description: "",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "cache_ttl_hours"],
    label: "缓存时长 (小时)",
    description: "相同消息 hash 复用",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "custom_rules"],
    label: "自定义规则",
    description: "只会追加到固定 system prompt 末尾；规则中写 ban 不会覆盖消息分类动作策略",
    kind: "template",
  },
  {
    tab: "ai",
    path: ["ai", "trigger_keywords"],
    label: "AI 触发关键词",
    description: "已毕业用户命中这些关键词时触发 AI 审核（一行一个，模糊匹配）",
    kind: "textarea",
  },
  {
    tab: "ai",
    path: ["ai", "check_profile_on_message"],
    label: "未毕业用户发言前审核简介",
    description:
      "new/suspicious 用户每条消息前重新审核其 bio，防止入群后偷改简介加广告。命中直接 ban",
    kind: "switch",
  },
  {
    tab: "ai",
    path: ["ai", "profile_on_message_mode"],
    label: "发言前简介审核模式",
    description: "keyword=用 ProfileBlacklist 关键词命中；ai=调 AI 判定",
    kind: "text",
  },
  {
    tab: "ai",
    path: ["ai", "bio_cache_ttl_minutes"],
    label: "Bio 缓存分钟数",
    description:
      "缓存 bio，节流 Telegram getChat 调用；0=不缓存每次现查；建议 10-30 分钟",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "thresholds", "ban"],
    label: "Ban 阈值",
    description: "0-1，超过此分直接 Ban",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "thresholds", "mute"],
    label: "Mute 阈值",
    description: "0-1",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "thresholds", "warn"],
    label: "Warn 阈值",
    description: "0-1。简介危险判定达到此阈值后直接封禁；消息处罚仍按分类策略。",
    kind: "number",
  },
  {
    tab: "ai",
    path: ["ai", "thresholds", "flag"],
    label: "Flag 阈值",
    description: "0-1",
    kind: "number",
  },
];

const tabs = [
  { value: "basic", label: "群概览" },
  { value: "verify", label: "验证与资料" },
  { value: "join-protection", label: "入群防护" },
  { value: "filter", label: "消息过滤" },
  { value: "replies", label: "关键词回复" },
  { value: "warnings", label: "警告" },
  { value: "anti-spam", label: "反垃圾" },
  { value: "ai", label: "AI 审核" },
  { value: "feedback", label: "动作反馈" },
  { value: "logging", label: "运行日志" },
  { value: "audit", label: "变更审计" },
  { value: "scheduled", label: "定时消息" },
  { value: "exempt-users", label: "用户豁免" },
];

const INDEPENDENT_TABS = new Set(["scheduled", "join-protection"]);

const configScenes = [
  { value: "overview", label: "群概览", tabs: ["basic"] },
  { value: "membership", label: "入群与资料", tabs: ["verify", "join-protection"] },
  { value: "content", label: "内容与处置", tabs: ["filter", "replies", "warnings"] },
  { value: "automation", label: "群运营", tabs: ["anti-spam", "scheduled"] },
  { value: "intelligence", label: "AI 与反馈", tabs: ["ai", "feedback"] },
  { value: "records", label: "记录与诊断", tabs: ["logging", "audit"] },
  { value: "exempt-users", label: "用户豁免", tabs: ["exempt-users"] },
] as const;

function tabsForScene(scene: string) {
  const selected = configScenes.find((item) => item.value === scene) ?? configScenes[1];
  return selected.tabs
    .map((value) => tabs.find((tab) => tab.value === value))
    .filter((tab): tab is (typeof tabs)[number] => Boolean(tab));
}

type ConfigFieldGroupDescriptor = {
  key: string;
  tab: string;
  title: string;
  parentPath?: string;
  childPaths: string[];
  description?: string;
  childBadges?: Record<string, string>;
};

const configFieldGroups: ConfigFieldGroupDescriptor[] = [
  {
    key: "verify.core",
    tab: "verify",
    title: "入群验证",
    parentPath: "verify.enabled",
    childPaths: [
      "verify.method",
      "verify.timeout_seconds",
      "verify.fail_action",
      "verify.delete_join_message",
    ],
  },
  {
    key: "verify.welcome_message",
    tab: "verify",
    title: "欢迎语",
    parentPath: "verify.welcome_message.enabled",
    childPaths: [
      "verify.welcome_message.template",
      "verify.welcome_message.rules_link",
      "verify.welcome_message.delete_after_seconds",
      "verify.welcome_message.parse_mode",
    ],
  },
  {
    key: "verify.profile",
    tab: "verify",
    title: "资料审核",
    parentPath: "verify.check_profile",
    childPaths: ["verify.profile_check_mode", "verify.profile_blacklist"],
  },
  {
    key: "filter.keywords",
    tab: "filter",
    title: "关键词过滤",
    parentPath: "filter.keywords.enabled",
    childPaths: [
      "filter.keywords.list",
      "filter.keywords.action",
      "filter.keywords.case_sensitive",
    ],
  },
  {
    key: "filter.regex",
    tab: "filter",
    title: "正则过滤",
    parentPath: "filter.regex.enabled",
    childPaths: ["filter.regex.patterns", "filter.regex.action"],
  },
  {
    key: "filter.links",
    tab: "filter",
    title: "链接过滤",
    parentPath: "filter.links.enabled",
    childPaths: [
      "filter.links.whitelist",
      "filter.links.action",
      "filter.links.exempt_admins",
    ],
  },
  {
    key: "filter.bot",
    tab: "filter",
    title: "Bot 入群管控",
    childPaths: [
      "filter.other_bots_action",
      "filter.bot_whitelist",
      "filter.ban_bot_inviter_on_violation",
    ],
    description: "非白名单 Bot 入群后的处理方式，以及违规时是否追责邀请人。",
  },
  {
    key: "filter.usernames",
    tab: "filter",
    title: "用户名黑名单",
    parentPath: "filter.usernames.enabled",
    childPaths: ["filter.usernames.blacklist", "filter.usernames.action"],
  },
  {
    key: "filter.require_username",
    tab: "filter",
    title: "强制设置用户名",
    parentPath: "filter.require_username.enabled",
    childPaths: [
      "filter.require_username.scope",
      "filter.require_username.mute_seconds",
      "filter.require_username.auto_delete_seconds",
    ],
    description:
      "拦截无 @用户名 的成员发言：先删除该条消息并临时禁言，群内附上『☑️ 自助解禁』按钮，本人设置用户名后点击即可核验解禁。",
  },
  {
    key: "filter.deleted_account",
    tab: "filter",
    title: "Deleted Account 防护",
    parentPath: "filter.deleted_account.enabled",
    childPaths: [],
    description: "命中显示名或用户名后立即清理消息并永久封禁，且不豁免管理员。",
  },
  {
    key: "filter.new_user",
    tab: "filter",
    title: "未毕业用户限制",
    parentPath: "filter.new_user.enabled",
    childPaths: [
      "filter.new_user.no_links",
      "filter.new_user.no_forwards",
      "filter.new_user.no_media",
      "filter.new_user.no_invites",
      "filter.new_user.max_messages_per_minute",
    ],
    description:
      "new/suspicious 用户处于未毕业状态；媒体优先尝试 Telegram 权限限制，链接/转发/邀请使用事件后处理兜底，命中均不计警告。",
  },
  {
    key: "warnings",
    tab: "warnings",
    title: "警告系统",
    parentPath: "warnings.enabled",
    childPaths: [
      "warnings.max_warns",
      "warnings.action_at_max",
      "warnings.decay_days",
    ],
  },
  {
    key: "anti_spam.rate_limit",
    tab: "anti-spam",
    title: "速率限制",
    parentPath: "anti_spam.rate_limit.enabled",
    childPaths: [
      "anti_spam.rate_limit.messages_per_10s",
      "anti_spam.rate_limit.action",
    ],
  },
  {
    key: "ai.video_review",
    tab: "ai",
    title: "视频审核",
    parentPath: "ai.video_moderation_enabled",
    childPaths: [
      "ai.include_video_note",
      "ai.video_max_bytes",
      "ai.video_max_duration_sec",
      "ai.video_frame_count",
      "ai.video_concurrency",
    ],
  },
  {
    key: "ai.graduation",
    tab: "ai",
    title: "信任毕业",
    childPaths: ["ai.graduate_after_messages", "ai.graduate_after_days"],
    description: "用户通过足够 clean 消息后从未毕业状态转为可信。",
    childBadges: {
      "ai.graduate_after_days": "废弃",
    },
  },
  {
    key: "ai.profile_on_message",
    tab: "ai",
    title: "发言前简介审核",
    parentPath: "ai.check_profile_on_message",
    childPaths: ["ai.profile_on_message_mode", "ai.bio_cache_ttl_minutes"],
  },
  {
    key: "ai.thresholds",
    tab: "ai",
    title: "处罚阈值",
    childPaths: [
      "ai.thresholds.ban",
      "ai.thresholds.mute",
      "ai.thresholds.warn",
      "ai.thresholds.flag",
    ],
    description: "AI 风险分达到阈值时触发对应动作。",
  },
];

const configFieldGroupByPath = new Map<string, ConfigFieldGroupDescriptor>();

for (const group of configFieldGroups) {
  if (group.parentPath) {
    configFieldGroupByPath.set(group.parentPath, group);
  }
  for (const childPath of group.childPaths) {
    configFieldGroupByPath.set(childPath, group);
  }
}

function fieldPathKey(path: string[]) {
  return path.join(".");
}

function getConfigFieldGroup(field: FieldDescriptor) {
  return configFieldGroupByPath.get(fieldPathKey(field.path));
}

function isConfigFieldGroupTrigger(
  field: FieldDescriptor,
  group: ConfigFieldGroupDescriptor,
) {
  return fieldPathKey(field.path) === (group.parentPath ?? group.childPaths[0]);
}

type Props = {
  group: Group;
  mergedPolicy: GuardPolicy;
  configRevision: GroupConfigRevision;
};

type ProfileCheckLogFilters = {
  search: string;
  result: string;
  mode: string;
};

function formatTime(ts: string) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "-";
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBeijingTime(ts: string) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "-";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function truncateText(value: string, maxLength: number) {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength)}...`;
}

export function GroupConfigEditor({ group, mergedPolicy, configRevision }: Props) {
  const { pushToast } = useToast();
  const { confirmNavigation } = useDirtyNavigation();
  const [activeScene, setActiveScene] = useState("membership");
  const [activeTab, setActiveTab] = useState("verify");
  const [initialConfig, setInitialConfig] = useState<Record<string, unknown>>(
    group.config ?? {},
  );
  const [draft, setDraft] = useState<Record<string, unknown>>(
    group.config ?? {},
  );
  const [mergedPolicyState, setMergedPolicyState] =
    useState<GuardPolicy>(mergedPolicy);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditExpanded, setAuditExpanded] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState<GroupConfigRevision | null>(configRevision);
  const [profileCheckLogs, setProfileCheckLogs] = useState<ProfileCheckLog[]>(
    [],
  );
  const [profileCheckTotal, setProfileCheckTotal] = useState(0);
  const [profileCheckPage, setProfileCheckPage] = useState(1);
  const [profileCheckLoading, setProfileCheckLoading] = useState(false);
  const [profileCheckDeleting, setProfileCheckDeleting] = useState(false);
  const [profileCheckRefreshKey, setProfileCheckRefreshKey] = useState(0);
  const [profileCheckFilters, setProfileCheckFilters] =
    useState<ProfileCheckLogFilters>({
      search: "",
      result: "",
      mode: "",
    });
  const [llmModelOptions, setLLMModelOptions] = useState<LLMModelOption[]>([]);
  const [llmOptionsError, setLLMOptionsError] = useState<string | null>(null);

  useEffect(() => {
    setInitialConfig(group.config ?? {});
    setDraft(group.config ?? {});
  }, [group.config]);

  useEffect(() => {
    setMergedPolicyState(mergedPolicy);
  }, [mergedPolicy]);

  useEffect(() => {
    setProfileCheckPage(1);
  }, [group.chat_id]);

  useEffect(() => {
    let alive = true;
    fetchModelOptions()
      .then((options) => {
        if (!alive) {
          return;
        }
        setLLMModelOptions(options);
        setLLMOptionsError(null);
      })
      .catch((error) => {
        if (!alive) {
          return;
        }
        setLLMModelOptions([]);
        setLLMOptionsError(
          error instanceof Error ? error.message : "加载模型列表失败",
        );
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    apiFetch<{ audit: AuditEntry[] }>(
      `/api/admin/audit?chat_id=${group.chat_id}&limit=50`,
    )
      .then((p) => setAudit(p.audit ?? []))
      .catch((e) =>
        pushToast(e instanceof Error ? e.message : "加载失败", "error"),
      );
  }, [group.chat_id, pushToast]);

  useEffect(() => {
    if (activeTab !== "verify") {
      return;
    }

    const timer = window.setTimeout(() => {
      setProfileCheckLoading(true);
      fetchProfileCheckLogs(group.chat_id, {
        page: profileCheckPage,
        pageSize: 20,
        search: profileCheckFilters.search,
        result: profileCheckFilters.result,
        mode: profileCheckFilters.mode,
      })
        .then((payload) => {
          setProfileCheckLogs(payload.items ?? []);
          setProfileCheckTotal(payload.total ?? 0);
        })
        .catch((error) => {
          setProfileCheckLogs([]);
          setProfileCheckTotal(0);
          pushToast(
            error instanceof Error ? error.message : "加载失败",
            "error",
          );
        })
        .finally(() => setProfileCheckLoading(false));
    }, 250);

    return () => window.clearTimeout(timer);
  }, [
    activeTab,
    group.chat_id,
    profileCheckFilters.mode,
    profileCheckFilters.result,
    profileCheckFilters.search,
    profileCheckPage,
    profileCheckRefreshKey,
    pushToast,
  ]);

  const isDirty = useMemo(
    () => JSON.stringify(initialConfig) !== JSON.stringify(draft),
    [draft, initialConfig],
  );
  useDirtyGuard(isDirty, "群策略尚有未保存修改，确定离开吗？", "group-policy");

  function independentTabMessage(tab: string) {
    return tab === "scheduled"
      ? "定时消息草稿尚未保存，确定切换吗？"
      : "入群防护草稿尚未保存，确定切换吗？";
  }

  function independentTabScope(tab: string) {
    return tab === "scheduled" ? "scheduled-messages" : "join-protection";
  }

  function changeTab(nextTab: string) {
    if (nextTab === activeTab) {
      return;
    }
    if (
      INDEPENDENT_TABS.has(activeTab) &&
      !confirmNavigation(
        independentTabMessage(activeTab),
        independentTabScope(activeTab),
      )
    ) {
      return;
    }
    setActiveTab(nextTab);
  }

  function changeScene(nextScene: string) {
    const nextTab = tabsForScene(nextScene)[0]?.value;
    if (!nextTab) {
      return;
    }
    if (
      nextTab !== activeTab &&
      INDEPENDENT_TABS.has(activeTab) &&
      !confirmNavigation(
        independentTabMessage(activeTab),
        independentTabScope(activeTab),
      )
    ) {
      return;
    }
    setActiveScene(nextScene);
    setActiveTab(nextTab);
  }

  const tabFields = fieldDescriptors
    .filter((f) => f.tab === activeTab)
    .filter((f) => {
      // hide profile_blacklist unless profile_check_mode === "keyword"
      if (f.path.join(".") === "verify.profile_blacklist") {
        const mode = String(
          getEffectiveValue(draft, mergedPolicyState, [
            "verify",
            "profile_check_mode",
          ]) ?? "keyword",
        );
        return mode === "keyword";
      }
      return true;
    });

  const welcomePreview = renderWelcomePreview(
    getEffectiveValue(draft, mergedPolicyState, [
      "verify",
      "welcome_message",
      "template",
    ]),
    {
      groupTitle: group.title,
      groupId: group.chat_id,
      memberCount: group.member_count,
      rulesLink: String(
        getEffectiveValue(draft, mergedPolicyState, [
          "verify",
          "welcome_message",
          "rules_link",
        ]) ?? "",
      ),
    },
  );
  const keywordRepliesInherited = !hasPath(draft, [
    "messages",
    "keyword_replies",
  ]);
  const keywordRepliesValue = getEffectiveValue(draft, mergedPolicyState, [
    "messages",
    "keyword_replies",
  ]);
  const mergedKeywordReplies = (getPathValue(mergedPolicyState, [
    "messages",
    "keyword_replies",
  ]) ?? []) as KeywordReplyRule[];
  const keywordReplies = (
    Array.isArray(keywordRepliesValue)
      ? (keywordRepliesValue as KeywordReplyRule[])
      : []
  ).map((rule) => {
    const stats = mergedKeywordReplies.find((r) => r.id === rule.id);
    return stats
      ? {
          ...rule,
          trigger_count: stats.trigger_count ?? rule.trigger_count,
          last_triggered_at: stats.last_triggered_at ?? rule.last_triggered_at,
        }
      : rule;
  });
  const checkProfileEnabled = Boolean(
    getEffectiveValue(draft, mergedPolicyState, ["verify", "check_profile"]) ??
    false,
  );

  function updateField(
    field: FieldDescriptor,
    rawValue: string | boolean | string[],
  ) {
    const next = structuredClone(draft) as Record<string, unknown>;
    let value: unknown = rawValue;

    if (field.kind === "number") {
      const parsed = Number(rawValue);
      value = Number.isFinite(parsed) ? parsed : 0;
    }
    if (field.kind === "textarea") {
      value = parseArrayValue(String(rawValue));
    }
    if (field.kind === "username-list") {
      value = parseArrayValue(String(rawValue)).map((item) =>
        item.replace(/^@+/, "").trim().toLowerCase(),
      );
    }
    if (field.kind === "model-ref-list") {
      value = Array.isArray(rawValue)
        ? rawValue.map((item) => item.trim()).filter(Boolean)
        : parseArrayValue(String(rawValue));
    }
    if (field.kind === "template" || field.kind === "text") {
      value = String(rawValue);
    }
    if (field.kind === "model-ref") {
      value = String(rawValue);
    }
    if (
      field.path.join(".") === "logging.log_chat_id" &&
      String(rawValue).trim() === ""
    ) {
      value = null;
    }

    setPath(next, field.path, value);
    setDraft(next);
  }

  function toggleInherited(field: FieldDescriptor, checked: boolean) {
    const next = structuredClone(draft) as Record<string, unknown>;
    if (checked) {
      removePath(next, field.path);
      setDraft(next);
      return;
    }
    const mergedValue = structuredClone(
      getPathValue(mergedPolicyState, field.path),
    );
    setPath(next, field.path, mergedValue);
    setDraft(next);
  }

  function renderConfigFieldCard(field: FieldDescriptor) {
    return (
      <ConfigFieldCard
        key={fieldPathKey(field.path)}
        field={field}
        draft={draft}
        mergedPolicy={mergedPolicyState}
        modelOptions={llmModelOptions}
        modelOptionsError={llmOptionsError}
        onToggleInherited={toggleInherited}
        onChange={updateField}
      />
    );
  }

  function renderConfigFieldGroup(group: ConfigFieldGroupDescriptor) {
    const parentField = group.parentPath
      ? tabFields.find((field) => fieldPathKey(field.path) === group.parentPath)
      : undefined;
    const childFields = group.childPaths
      .map((childPath) =>
        tabFields.find((field) => fieldPathKey(field.path) === childPath),
      )
      .filter((field): field is FieldDescriptor => Boolean(field));

    if (group.parentPath && !parentField) {
      return null;
    }
    if (!parentField && childFields.length === 0) {
      return null;
    }

    return (
      <ConfigFieldGroup
        key={group.key}
        group={group}
        parentField={parentField}
        childFields={childFields}
        draft={draft}
        mergedPolicy={mergedPolicyState}
        modelOptions={llmModelOptions}
        modelOptionsError={llmOptionsError}
        onToggleInherited={toggleInherited}
        onChange={updateField}
      />
    );
  }

  function discardConfig() {
    if (!isDirty || window.confirm("放弃当前群策略草稿？未保存修改将被丢弃。")) {
      setDraft(structuredClone(initialConfig) as Record<string, unknown>);
    }
  }

  async function saveConfig() {
    if (revision === null) { pushToast("缺少群配置版本，请保留草稿并刷新核对", "error"); return; }
    setSaving(true);
    try {
      const nextDraft = draft;
      const p = await apiFetch<{
        group: Group;
        merged_policy: GuardPolicy;
        config_revision?: unknown;
      }>(`/api/admin/groups/${group.chat_id}/config`, {
        method: "PUT",
        body: JSON.stringify({ expected_config_revision: revision, config: nextDraft }),
      });
      if (!isGroupConfigRevision(p.config_revision)) {
        setRevision(null);
        throw new Error("保存结果缺少群配置版本，请保留草稿并刷新核对");
      }
      setRevision(p.config_revision);
      setInitialConfig(p.group.config ?? {});
      setDraft(p.group.config ?? {});
      setMergedPolicyState(p.merged_policy);
      pushToast("已保存", "success");
    } catch (e) {
      pushToast(e instanceof ApiError && e.status === 409
        ? "群配置已被其他人更新，未覆盖远端配置。草稿仍在本页；请先复制保留修改，再刷新页面核对最新配置。"
        : e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  }

  function toggleAudit(id: number) {
    const next = new Set(auditExpanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setAuditExpanded(next);
  }

  function updateProfileCheckFilters(
    patch: Partial<ProfileCheckLogFilters>,
    resetPage = true,
  ) {
    setProfileCheckFilters((current) => ({ ...current, ...patch }));
    if (resetPage) {
      setProfileCheckPage(1);
    }
  }

  async function cleanupProfileCheckLogs(days: number) {
    if (!window.confirm(`确认清理 ${days} 天前的简介检查日志？`)) {
      return;
    }

    setProfileCheckDeleting(true);
    try {
      const payload = await deleteOldProfileCheckLogs(days);
      pushToast(`已清理 ${payload.deleted} 条日志`, "success");
      setProfileCheckPage(1);
      setProfileCheckRefreshKey((current) => current + 1);
    } catch (error) {
      pushToast(error instanceof Error ? error.message : "清理失败", "error");
    } finally {
      setProfileCheckDeleting(false);
    }
  }

  return (
    <div className="space-y-5 pb-20">
      <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]/60 p-3 md:p-4" aria-label="配置场景">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">策略工作区</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">按任务场景查看配置；日志与策略保存边界分开。</p>
          </div>
          <Badge tone={isDirty ? "warning" : "success"}>{isDirty ? "有未保存修改" : "已同步"}</Badge>
        </div>
        <Tabs
          tabs={configScenes.map(({ value, label }) => ({ value, label }))}
          value={activeScene}
          onValueChange={changeScene}
          className="w-full"
        />
        {activeScene !== "exempt-users" && (
          <Tabs
            tabs={tabsForScene(activeScene)}
            value={activeTab}
            onValueChange={changeTab}
            className="w-full border-0 bg-transparent p-0"
          />
        )}
      </section>

      {activeTab === "basic" && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>群信息</CardTitle>
            </CardHeader>
            <CardBody>
              <dl className="grid gap-3 text-sm">
                {[
                  ["群标题", group.title],
                  ["Chat ID", String(group.chat_id)],
                  ["类型", group.type],
                  ["成员数", String(group.member_count)],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    className="flex justify-between border-b border-[var(--border)] pb-2 last:border-0 last:pb-0"
                  >
                    <dt className="text-[var(--text-muted)]">{k}</dt>
                    <dd className="font-medium tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
            </CardBody>
          </Card>

          <Card className="md:col-span-2">
            <CardBody>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold">
                  <span>高级诊断 · 原始 JSON 与合并策略</span>
                  <span className="text-xs font-normal text-[var(--text-muted)] group-open:hidden">展开查看</span>
                  <span className="hidden text-xs font-normal text-[var(--text-muted)] group-open:inline">收起</span>
                </summary>
                <div className="mt-4 grid gap-4 xl:grid-cols-2">
                  <div>
                    <p className="mb-2 text-xs text-[var(--text-muted)]">当前群级覆盖（保存原样保留未知字段）</p>
                    <pre className="max-h-96 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-relaxed">
                      {JSON.stringify(draft, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-2 text-xs text-[var(--text-muted)]">合并后有效策略（只读诊断）</p>
                    <pre className="max-h-96 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-relaxed">
                      {JSON.stringify(mergedPolicyState, null, 2)}
                    </pre>
                  </div>
                </div>
              </details>
            </CardBody>
          </Card>
        </div>
      )}

      {activeTab !== "basic" &&
        activeTab !== "audit" &&
        activeTab !== "scheduled" &&
        activeTab !== "join-protection" &&
        activeTab !== "exempt-users" && (
          <fieldset disabled={saving} className="min-w-0 border-0 p-0">
            <div className="space-y-3">
            {tabFields.map((field) => {
              const group = getConfigFieldGroup(field);
              if (!group) {
                return renderConfigFieldCard(field);
              }
              if (!isConfigFieldGroupTrigger(field, group)) {
                return null;
              }
              return renderConfigFieldGroup(group);
            })}

            {activeTab === "verify" && (
              <ProfileCheckLogsSection
                enabled={checkProfileEnabled}
                items={profileCheckLogs}
                total={profileCheckTotal}
                page={profileCheckPage}
                loading={profileCheckLoading}
                deleting={profileCheckDeleting}
                filters={profileCheckFilters}
                onSearchChange={(search) =>
                  updateProfileCheckFilters({ search }, true)
                }
                onResultChange={(result) =>
                  updateProfileCheckFilters({ result }, true)
                }
                onModeChange={(mode) =>
                  updateProfileCheckFilters({ mode }, true)
                }
                onPageChange={setProfileCheckPage}
                onCleanup={cleanupProfileCheckLogs}
              />
            )}

            {activeTab === "verify" && (
              <Card>
                <CardHeader>
                  <CardTitle>欢迎语预览</CardTitle>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    用示例用户预览，群名即当前群
                  </p>
                </CardHeader>
                <CardBody>
                  <div
                    className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-4 text-sm leading-7"
                    dangerouslySetInnerHTML={{ __html: welcomePreview }}
                  />
                </CardBody>
              </Card>
            )}

            {activeTab === "feedback" && (
              <FeedbackSection
                value={
                  (getEffectiveValue(draft, mergedPolicyState, ["feedback"]) as
                    | Record<string, ActionFeedbackValue>
                    | undefined) ?? {}
                }
                onChange={(next) => {
                  const cur = structuredClone(draft) as Record<string, unknown>;
                  setPath(cur, ["feedback"], next);
                  setDraft(cur);
                }}
              />
            )}

            {activeTab === "replies" && (
              <KeywordReplySection
                rules={keywordReplies}
                inherited={keywordRepliesInherited}
                onToggleInherited={(checked) => {
                  const next = structuredClone(draft) as Record<
                    string,
                    unknown
                  >;
                  if (checked) {
                    removePath(next, ["messages", "keyword_replies"]);
                  } else {
                    setPath(
                      next,
                      ["messages", "keyword_replies"],
                      structuredClone(
                        getPathValue(mergedPolicyState, [
                          "messages",
                          "keyword_replies",
                        ]) ?? [],
                      ),
                    );
                  }
                  setDraft(next);
                }}
                onChange={(rules) => {
                  const next = structuredClone(draft) as Record<
                    string,
                    unknown
                  >;
                  setPath(next, ["messages", "keyword_replies"], rules);
                  setDraft(next);
                }}
              />
            )}
            </div>
          </fieldset>
        )}

      {activeTab === "scheduled" && <ScheduledMessagesEditor group={group} />}

      {activeTab === "join-protection" && <JoinProtectionEditor chatId={group.chat_id} />}

      {activeTab === "exempt-users" && <GroupExemptUsers chatId={String(group.chat_id)} />}

      {activeTab === "audit" && (
        <Card>
          <CardHeader>
            <CardTitle>最近变更 ({audit.length})</CardTitle>
          </CardHeader>
          {audit.length === 0 ? (
            <div className="px-5 py-12 text-center text-sm text-[var(--text-muted)]">
              无变更记录
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {audit.map((e) => {
                const open = auditExpanded.has(e.id);
                return (
                  <div key={e.id} className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleAudit(e.id)}
                      className="flex w-full items-center gap-3 text-left"
                    >
                      {open ? (
                        <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                      )}
                      <span className="text-[var(--text-muted)] tabular-nums text-sm whitespace-nowrap">
                        {formatTime(e.created_at)}
                      </span>
                      <code className="text-xs">{e.action}</code>
                      <span className="ml-auto text-xs text-[var(--text-muted)]">
                        admin {e.admin_id}
                      </span>
                    </button>
                    {open && (
                      <div className="mt-3 ml-7 grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs text-[var(--text-muted)] mb-1">
                            Before
                          </p>
                          <pre className="overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-relaxed">
                            {formatStructuredValue(e.before)}
                          </pre>
                        </div>
                        <div>
                          <p className="text-xs text-[var(--text-muted)] mb-1">
                            After
                          </p>
                          <pre className="overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-relaxed">
                            {formatStructuredValue(e.after)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* sticky save */}
      {activeTab !== "scheduled" && activeTab !== "join-protection" && (activeTab !== "exempt-users" || isDirty) && (
        <div className="glass-savebar miniapp-savebar fixed inset-x-3 bottom-4 z-20 flex items-center justify-between gap-3 rounded-2xl px-3 py-2.5 md:inset-x-auto md:bottom-6 md:left-[calc(17rem+2rem)] md:right-8 md:px-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{isDirty ? "群策略草稿" : "群策略已保存"}</p>
            <p className="hidden text-xs text-[var(--text-muted)] sm:block">{isDirty ? "切换主题或场景不会丢失草稿" : "只保存当前群策略，不会提交定时消息等独立资源"}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={discardConfig} disabled={!isDirty || saving}>放弃</Button>
            <Button onClick={saveConfig} disabled={!isDirty || saving || revision === null} variant={isDirty ? "primary" : "secondary"} size="sm">
              <Save className="h-4 w-4" />
              {saving ? "保存中…" : isDirty ? "保存策略" : "已保存"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

type ConfigFieldChangeHandler = (
  field: FieldDescriptor,
  value: string | boolean | string[],
) => void;

type ConfigFieldCommonProps = {
  draft: Record<string, unknown>;
  mergedPolicy: GuardPolicy;
  modelOptions: LLMModelOption[];
  modelOptionsError: string | null;
  onToggleInherited: (field: FieldDescriptor, checked: boolean) => void;
  onChange: ConfigFieldChangeHandler;
};

type ConfigFieldCardProps = ConfigFieldCommonProps & {
  field: FieldDescriptor;
};

type ConfigFieldGroupProps = ConfigFieldCommonProps & {
  group: ConfigFieldGroupDescriptor;
  parentField?: FieldDescriptor;
  childFields: FieldDescriptor[];
};

function formatEffectiveValue(value: unknown) {
  if (value === undefined) return "未设置";
  if (value === null) return "空值";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value.trim() === "" ? "空字符串" : value;
  if (Array.isArray(value)) return value.length === 0 ? "空列表" : `${value.length} 项`;
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "对象";
    }
  }
  return String(value);
}

function ConfigFieldMeta({ value, inherited }: { value: unknown; inherited: boolean }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)]">
      <span>有效值：<strong className="font-medium text-[var(--text)]">{formatEffectiveValue(value)}</strong></span>
      <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5">来源：{inherited ? "全局继承" : "群级自定义"}</span>
    </div>
  );
}

function ConfigFieldCard({
  field,
  draft,
  mergedPolicy,
  modelOptions,
  modelOptionsError,
  onToggleInherited,
  onChange,
}: ConfigFieldCardProps) {
  const inherited = !hasPath(draft, field.path);
  const value = getEffectiveValue(draft, mergedPolicy, field.path);

  return (
    <Card>
      <CardBody>
        <div className="mb-3 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{field.label}</p>
            {field.description && (
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {field.description}
              </p>
            )}
            <ConfigFieldMeta value={value} inherited={inherited} />
          </div>
          <ConfigInheritanceToggle
            inherited={inherited}
            onChange={(checked) => onToggleInherited(field, checked)}
          />
        </div>
        <FieldControl
          field={field}
          value={value}
          inherited={inherited}
          modelOptions={modelOptions}
          modelOptionsError={modelOptionsError}
          onChange={onChange}
        />
      </CardBody>
    </Card>
  );
}

function ConfigFieldGroup({
  group,
  parentField,
  childFields,
  draft,
  mergedPolicy,
  modelOptions,
  modelOptionsError,
  onToggleInherited,
  onChange,
}: ConfigFieldGroupProps) {
  const parentInherited = parentField
    ? !hasPath(draft, parentField.path)
    : false;
  const parentValue = parentField
    ? getEffectiveValue(draft, mergedPolicy, parentField.path)
    : undefined;
  const description = group.description ?? parentField?.description;
  const [expanded, setExpanded] = useState(false);

  return (
    <Card className="border-[var(--border-strong)] bg-[var(--surface)]">
      <CardBody className="space-y-4">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-base font-semibold">{group.title}</p>
              {parentField ? (
                <Badge tone="info">总开关</Badge>
              ) : (
                <Badge>分组</Badge>
              )}
            </div>
            {description && (
              <p className="text-xs text-[var(--text-muted)]">
                {description}
              </p>
            )}
            {parentField && <ConfigFieldMeta value={parentValue} inherited={parentInherited} />}
          </div>

          {parentField && (
            <div className="flex items-center gap-3 md:flex-col md:items-end">
              <ConfigInheritanceToggle
                inherited={parentInherited}
                onChange={(checked) => onToggleInherited(parentField, checked)}
              />
              <FieldControl
                field={parentField}
                value={parentValue}
                inherited={parentInherited}
                modelOptions={modelOptions}
                modelOptionsError={modelOptionsError}
                onChange={onChange}
              />
            </div>
          )}
        </div>

        {childFields.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
              className="flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              {expanded ? "收起详细设置" : `展开详细设置（${childFields.length} 项）`}
            </button>
            {expanded && (
              <div className="border-l-2 border-[var(--accent)]/40 pl-4">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)]">
                  <div className="divide-y divide-[var(--border)]">
                    {childFields.map((field) => (
                      <ConfigFieldChildRow
                        key={fieldPathKey(field.path)}
                        field={field}
                        badge={group.childBadges?.[fieldPathKey(field.path)]}
                        draft={draft}
                        mergedPolicy={mergedPolicy}
                        modelOptions={modelOptions}
                        modelOptionsError={modelOptionsError}
                        onToggleInherited={onToggleInherited}
                        onChange={onChange}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function ConfigFieldChildRow({
  field,
  badge,
  draft,
  mergedPolicy,
  modelOptions,
  modelOptionsError,
  onToggleInherited,
  onChange,
}: ConfigFieldCommonProps & { field: FieldDescriptor; badge?: string }) {
  const inherited = !hasPath(draft, field.path);
  const value = getEffectiveValue(draft, mergedPolicy, field.path);
  const wideControl = isWideConfigField(field);

  return (
    <div
      className={
        wideControl
          ? "grid gap-3 px-3 py-3"
          : "grid gap-3 px-3 py-3 md:grid-cols-[minmax(0,1fr)_minmax(180px,320px)] md:items-center"
      }
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">{field.label}</p>
          {badge && <Badge>{badge}</Badge>}
        </div>
        {field.description && (
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {field.description}
          </p>
        )}
        {field.path.join(".") === "verify.method" && <DualCaptchaAvailability />}
        <ConfigFieldMeta value={value} inherited={inherited} />
        <ConfigInheritanceToggle
          inherited={inherited}
          onChange={(checked) => onToggleInherited(field, checked)}
          className="mt-2"
        />
      </div>
      <div
        className={
          wideControl
            ? "w-full"
            : "w-full md:max-w-[320px] md:justify-self-end"
        }
      >
        <FieldControl
          field={field}
          value={value}
          inherited={inherited}
          modelOptions={modelOptions}
          modelOptionsError={modelOptionsError}
          onChange={onChange}
        />
      </div>
    </div>
  );
}

function ConfigInheritanceToggle({
  inherited,
  onChange,
  className,
}: {
  inherited: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <label
      className={[
        "inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--text-subtle)] cursor-pointer select-none",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <input
        type="checkbox"
        checked={inherited}
        onChange={(event) => onChange(event.target.checked)}
        className="rounded border-[var(--border)]"
      />
      继承全局
    </label>
  );
}

function isWideConfigField(field: FieldDescriptor) {
  return (
    field.kind === "textarea" ||
    field.kind === "template" ||
    field.kind === "username-list" ||
    field.kind === "model-ref-list"
  );
}

function ProfileCheckLogsSection({
  enabled,
  items,
  total,
  page,
  loading,
  deleting,
  filters,
  onSearchChange,
  onResultChange,
  onModeChange,
  onPageChange,
  onCleanup,
}: {
  enabled: boolean;
  items: ProfileCheckLog[];
  total: number;
  page: number;
  loading: boolean;
  deleting: boolean;
  filters: ProfileCheckLogFilters;
  onSearchChange: (value: string) => void;
  onResultChange: (value: string) => void;
  onModeChange: (value: string) => void;
  onPageChange: (value: number) => void;
  onCleanup: (days: number) => void;
}) {
  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <CardTitle>📋 简介检查日志</CardTitle>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              展示每次 `checkProfile` 的执行结果，支持搜索、筛选和按天清理。
            </p>
          </div>
          {!enabled ? (
            <Badge>资料检查已关闭</Badge>
          ) : (
            <Badge>{`共 ${total} 条`}</Badge>
          )}
        </div>
      </CardHeader>
      {!enabled ? (
        <CardBody>
          <div className="rounded-md border border-dashed border-[var(--border)] bg-[var(--surface-2)] px-4 py-6 text-sm text-[var(--text-muted)]">
            资料检查已关闭
          </div>
        </CardBody>
      ) : (
        <CardBody className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px_180px]">
            <Input
              value={filters.search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索用户名 / Bio"
            />
            <Select
              value={filters.result}
              onChange={(e) => onResultChange(e.target.value)}
              options={[
                { label: "全部结果", value: "" },
                { label: "通过", value: "pass" },
                { label: "命中", value: "hit" },
                { label: "跳过", value: "skip" },
                { label: "错误", value: "error" },
              ]}
            />
            <Select
              value={filters.mode}
              onChange={(e) => onModeChange(e.target.value)}
              options={[
                { label: "全部模式", value: "" },
                { label: "入群关键词 (keyword)", value: "keyword" },
                { label: "入群AI (ai)", value: "ai" },
                {
                  label: "发言前关键词 (on_message_keyword)",
                  value: "on_message_keyword",
                },
                { label: "发言前AI (on_message_ai)", value: "on_message_ai" },
              ]}
            />
          </div>

          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>时间</TableHeaderCell>
                <TableHeaderCell>用户</TableHeaderCell>
                <TableHeaderCell>Bio</TableHeaderCell>
                <TableHeaderCell>模式</TableHeaderCell>
                <TableHeaderCell>结果</TableHeaderCell>
                <TableHeaderCell>详情</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="text-center text-[var(--text-muted)]"
                  >
                    加载中...
                  </TableCell>
                </TableRow>
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="text-center text-[var(--text-muted)]"
                  >
                    暂无日志
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => {
                  const bio = item.bio ?? "";
                  const username = item.username?.trim() ?? "";
                  const userLabel = [item.user_name?.trim(), username]
                    .filter(Boolean)
                    .join(" ");
                  const detail = buildProfileCheckLogDetail(item);

                  return (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap tabular-nums text-[var(--text-muted)]">
                        {formatBeijingTime(item.created_at)}
                      </TableCell>
                      <TableCell className="max-w-[180px]">
                        <div className="truncate font-medium">
                          {userLabel || `用户 ${item.user_id}`}
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                          ID {item.user_id}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-[320px]" title={bio || "-"}>
                        <span className="block truncate">
                          {bio ? truncateText(bio, 50) : "-"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          tone={item.check_mode === "ai" ? "info" : "default"}
                        >
                          {item.check_mode}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge tone={profileCheckResultTone(item.result)}>
                          {profileCheckResultLabel(item.result)}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-[240px]" title={detail}>
                        <span className="block truncate">{detail}</span>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>

          <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onCleanup(30)}
                disabled={deleting}
              >
                {deleting ? "清理中..." : "清理 30 天前日志"}
              </Button>
            </div>
            <div className="flex items-center gap-2 self-end md:self-auto">
              <span className="text-xs text-[var(--text-muted)]">
                {`第 ${Math.min(page, totalPages)} / ${totalPages} 页`}
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onPageChange(Math.max(1, page - 1))}
                disabled={page <= 1 || loading}
              >
                上一页
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onPageChange(Math.min(totalPages, page + 1))}
                disabled={page >= totalPages || loading}
              >
                下一页
              </Button>
            </div>
          </div>
        </CardBody>
      )}
    </Card>
  );
}

function profileCheckResultTone(
  result: string,
): "success" | "danger" | "default" | "warning" {
  switch (result) {
    case "pass":
      return "success";
    case "hit":
      return "danger";
    case "error":
      return "warning";
    default:
      return "default";
  }
}

function profileCheckResultLabel(result: string) {
  switch (result) {
    case "pass":
      return "通过";
    case "hit":
      return "命中";
    case "skip":
      return "跳过";
    case "error":
      return "错误";
    default:
      return result || "-";
  }
}

function buildProfileCheckLogDetail(item: ProfileCheckLog) {
  if (item.check_mode === "ai") {
    const parts = [item.ai_verdict ?? ""];
    if (typeof item.ai_confidence === "number") {
      parts.push(`${Math.round(item.ai_confidence * 100)}%`);
    }
    if (item.result === "hit" && item.matched_rule) {
      parts.push(item.matched_rule);
    }
    return parts.filter(Boolean).join(" | ") || "-";
  }
  if (item.result === "hit") {
    return item.matched_rule ?? "-";
  }
  return "-";
}

type ActionFeedbackValue = {
  enabled: boolean;
  template: string;
  auto_delete_seconds: number;
  reply_to_message: boolean;
  parse_mode?: string;
};

type FeedbackActionMeta = {
  key: string;
  label: string;
  description: string;
  vars: string;
  defaultTemplate: string;
  defaultEnabled: boolean;
  defaultAutoDelete: number;
  defaultReplyToMsg: boolean;
};

const FEEDBACK_PRESETS: Record<
  "professional" | "community" | "fun",
  { label: string; description: string; templates: Record<string, string> }
> = {
  professional: {
    label: "✨ 专业安检风（推荐）",
    description: "结构化展示对象、动作与原因，可点击用户提及",
    templates: {
      delete_msg: "🧹 消息已清理 · {user_mention}\n原因：{reason}",
      mute: "🔇 临时禁言 · {user_mention}\n时长：{duration} · 原因：{reason}",
      kick: "🚪 移出群聊 · {user_mention}\n原因：{reason}（遵守群规后可重新加入）",
      ban: "🚫 成员封禁 · {user_mention}\n原因：{reason}",
      warn: "⚠️ 违规警告 · {user_mention}（{current}/{limit}）\n原因：{reason}",
      verify_pass: "✅ 入群验证通过 · 欢迎 {user_mention} 加入，请遵守群规理性交流",
      verify_fail: "⌛ 入群验证未通过 · {user_mention}\n原因：{reason}（已移出群聊，可重新申请）",
      cas_hit: "🛡 CAS 反垃圾拦截 · {user_mention} 命中黑名单，已移出封禁",
      trust_graduated: "🎓 信任升级 · {user_mention} 已通过新成员观察期，解锁完整发言权限",
      admin_action: "🛡 管理员处置 · {admin_mention} 对 {user_mention} 执行了「{action}」\n原因：{reason}",
    },
  },
  community: {
    label: "🌿 温和社区风",
    description: "自然友好、单段紧凑，适合综合交流群",
    templates: {
      delete_msg: "🧹 已清理 {user_mention} 的一条违规消息（{reason}）。",
      mute: "🤐 {user_mention} 已被临时禁言 {duration}（原因：{reason}），请遵守群规理性交流。",
      kick: "👋 {user_mention} 因「{reason}」已被移出群聊，了解群规后欢迎重新申请。",
      ban: "🚫 {user_mention} 因违反群规已被封禁（原因：{reason}）。",
      warn: "⚠️ 提醒 {user_mention}：累计警告 {current}/{limit}（原因：{reason}），请注意发言规范。",
      verify_pass: "🎉 欢迎 {user_mention} 通过入群验证！发言前请先阅读群规。",
      verify_fail: "⌛ {user_mention} 入群验证未通过（{reason}），已自动移出，真人欢迎重新申请加群。",
      cas_hit: "🚫 {user_mention} 命中 CAS 反垃圾黑名单，已自动拦截。",
      trust_graduated: "🎓 恭喜 {user_mention} 完成新人观察期，解锁全部群聊权限！",
      admin_action: "👮 管理员 {admin_mention} 对 {user_mention} 执行了「{action}」· 原因：{reason}",
    },
  },
  fun: {
    label: "🎭 趣味执勤风",
    description: "轻松幽默的群管语气，带可点击昵称提及",
    templates: {
      delete_msg: "🧹 {user_mention} 的消息被清扫员扫进垃圾桶了（{reason}）",
      mute: "🤐 {user_mention} 被贴了 {duration} 的封口胶，冷静思考一下人生（{reason}）",
      kick: "👢 {user_mention} 被礼送出境，下次再来请文明发言（{reason}）",
      ban: "🚓 {user_mention} 被正义执法带走调查。\n理由：{reason}",
      warn: "⚠️ 警告一下 {user_mention}，当前累计 {current}/{limit}。再犯就请喝茶了（{reason}）",
      verify_pass: "✅ {user_mention} 通过安检，欢迎入群！麻烦看下群规，别在违规榜上见到你",
      verify_fail: "⌛ {user_mention} 安检未通过（{reason}），已被礼送出境。真人欢迎重新申请加群",
      cas_hit: "🚫 {user_mention} 已被 CAS 全网通缉，直接押送离场",
      trust_graduated: "🎓 恭喜 {user_mention} 通过见习期，正式成为群里的老熟人！",
      admin_action: "👮 {admin_mention} 对 {user_mention} 执行了「{action}」。理由：{reason}",
    },
  },
};

const FEEDBACK_SAMPLE_VARS: Record<string, string> = {
  "{user}": "143177040",
  "{user_mention}": "@alice_dev",
  "{admin}": "10001",
  "{admin_mention}": "@group_admin",
  "{duration}": "10分钟",
  "{reason}": "发送未授权推广链接",
  "{current}": "1",
  "{limit}": "3",
  "{group}": "RFCHOST 官方群",
  "{days}": "3",
  "{messages}": "5",
  "{action}": "警告",
};

function renderFeedbackPreview(template: string): string {
  let out = template || "";
  for (const [k, v] of Object.entries(FEEDBACK_SAMPLE_VARS)) {
    out = out.split(k).join(v);
  }
  return out;
}

const FEEDBACK_ACTIONS: FeedbackActionMeta[] = [
  {
    key: "delete_msg",
    label: "删除消息",
    description: "命中过滤/AI 时删除消息的反馈（默认关闭，避免刷屏）",
    vars: "{user_mention} {user} {reason} {group}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.delete_msg,
    defaultEnabled: false,
    defaultAutoDelete: 15,
    defaultReplyToMsg: false,
  },
  {
    key: "mute",
    label: "禁言",
    description: "禁言用户时的反馈",
    vars: "{user_mention} {user} {duration} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.mute,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: false,
  },
  {
    key: "kick",
    label: "踢出",
    description: "踢出用户时的反馈",
    vars: "{user_mention} {user} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.kick,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: false,
  },
  {
    key: "ban",
    label: "封禁",
    description: "封禁用户时的反馈",
    vars: "{user_mention} {user} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.ban,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: false,
  },
  {
    key: "warn",
    label: "警告",
    description: "警告累加时的反馈（显示当前/上限）",
    vars: "{user_mention} {user} {current} {limit} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.warn,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: true,
  },
  {
    key: "verify_pass",
    label: "验证通过",
    description: "新人验证通过时的反馈（默认关闭）",
    vars: "{user_mention} {user} {group}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.verify_pass,
    defaultEnabled: false,
    defaultAutoDelete: 15,
    defaultReplyToMsg: false,
  },
  {
    key: "verify_fail",
    label: "验证失败/超时",
    description:
      "新人验证失败或超时被踢时的反馈。当原验证卡已被直接编辑为结果提示时不会重复发送，避免双倍消息。",
    vars: "{user_mention} {user} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.verify_fail,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: false,
  },
  {
    key: "cas_hit",
    label: "CAS 命中",
    description: "用户命中 CAS 黑名单被封时的反馈",
    vars: "{user_mention} {user} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.cas_hit,
    defaultEnabled: true,
    defaultAutoDelete: 60,
    defaultReplyToMsg: false,
  },
  {
    key: "trust_graduated",
    label: "信任毕业",
    description: "用户完成观察期成为可信成员时的反馈（默认关闭）",
    vars: "{user_mention} {user} {days} {messages}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.trust_graduated,
    defaultEnabled: false,
    defaultAutoDelete: 30,
    defaultReplyToMsg: false,
  },
  {
    key: "admin_action",
    label: "管理员操作",
    description: "/warn /ban /mute 等管理员命令后的反馈",
    vars: "{admin_mention} {admin} {user_mention} {user} {action} {reason}",
    defaultTemplate: FEEDBACK_PRESETS.professional.templates.admin_action,
    defaultEnabled: true,
    defaultAutoDelete: 30,
    defaultReplyToMsg: false,
  },
];

function defaultFeedback(meta?: FeedbackActionMeta): ActionFeedbackValue {
  if (!meta) {
    return {
      enabled: false,
      template: "",
      auto_delete_seconds: 30,
      reply_to_message: false,
    };
  }
  return {
    enabled: meta.defaultEnabled,
    template: meta.defaultTemplate,
    auto_delete_seconds: meta.defaultAutoDelete,
    reply_to_message: meta.defaultReplyToMsg,
  };
}

export function FeedbackSection({
  value,
  onChange,
}: {
  value: Record<string, ActionFeedbackValue>;
  onChange: (next: Record<string, ActionFeedbackValue>) => void;
}) {
  // 首次渲染时把缺失的动作补齐默认值，避免保存时 template 为空
  useEffect(() => {
    const next = { ...value };
    let changed = false;
    for (const meta of FEEDBACK_ACTIONS) {
      if (!next[meta.key]) {
        next[meta.key] = defaultFeedback(meta);
        changed = true;
      }
    }
    if (changed) {
      onChange(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateOne(key: string, patch: Partial<ActionFeedbackValue>) {
    const meta = FEEDBACK_ACTIONS.find((x) => x.key === key);
    const cur = { ...(value[key] ?? defaultFeedback(meta)) };
    const next = { ...cur, ...patch };
    onChange({ ...value, [key]: next });
  }

  function applyPreset(presetKey: "professional" | "community" | "fun") {
    const preset = FEEDBACK_PRESETS[presetKey];
    const next = { ...value };
    for (const meta of FEEDBACK_ACTIONS) {
      const cur = { ...(next[meta.key] ?? defaultFeedback(meta)) };
      cur.template = preset.templates[meta.key] ?? meta.defaultTemplate;
      next[meta.key] = cur;
    }
    onChange(next);
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>动作反馈风格预设</CardTitle>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              一键切换全套群内反馈文案（保留各动作当前的启用开关与自动撤回秒数）。推荐使用{" "}
              <code>{"{user_mention}"}</code> 显示可点击的用户昵称。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(
              Object.entries(FEEDBACK_PRESETS) as Array<
                [
                  "professional" | "community" | "fun",
                  (typeof FEEDBACK_PRESETS)["professional"],
                ]
              >
            ).map(([k, preset]) => (
              <Button
                key={k}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => applyPreset(k)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </CardHeader>
      </Card>
      {FEEDBACK_ACTIONS.map((item) => {
        const v = value[item.key] ?? defaultFeedback(item);
        const varTokens = item.vars.split(/\s+/).filter(Boolean);
        return (
          <Card key={item.key}>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle>{item.label}</CardTitle>
                  <Badge tone={v.enabled ? "info" : "default"}>
                    {v.enabled
                      ? v.auto_delete_seconds > 0
                        ? `${v.auto_delete_seconds}s 自删`
                        : "常驻保留"
                      : "已关闭"}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {item.description}
                </p>
              </div>
              <Switch
                checked={v.enabled}
                onChange={(checked) =>
                  updateOne(item.key, { enabled: checked })
                }
              />
            </CardHeader>
            {v.enabled && (
              <CardBody className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-medium text-[var(--text-muted)]">
                      回复模板（点击下方标签可插入变量）
                    </label>
                    <button
                      type="button"
                      className="text-xs text-[var(--accent)] hover:underline"
                      onClick={() =>
                        updateOne(item.key, { template: item.defaultTemplate })
                      }
                    >
                      重置为默认
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pb-1">
                    {varTokens.map((token) => (
                      <button
                        key={token}
                        type="button"
                        onClick={() =>
                          updateOne(item.key, {
                            template: `${v.template || item.defaultTemplate}${token}`,
                          })
                        }
                        className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        {token}
                      </button>
                    ))}
                  </div>
                  <Textarea
                    value={v.template || item.defaultTemplate}
                    onChange={(e) =>
                      updateOne(item.key, { template: e.target.value })
                    }
                    className="min-h-[80px] font-mono text-xs"
                    placeholder={item.defaultTemplate}
                  />
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs">
                    <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      群内发送效果预览
                    </span>
                    <p className="whitespace-pre-wrap text-[var(--text)]">
                      {renderFeedbackPreview(v.template || item.defaultTemplate)}
                    </p>
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--text-muted)]">
                      自动撤回秒数（0 = 不撤回）
                    </label>
                    <Input
                      type="number"
                      value={v.auto_delete_seconds}
                      onChange={(e) =>
                        updateOne(item.key, {
                          auto_delete_seconds: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </div>
                  <div className="flex items-end">
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={v.reply_to_message}
                        onChange={(checked) =>
                          updateOne(item.key, { reply_to_message: checked })
                        }
                      />
                      <span>Reply 违规消息</span>
                    </label>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-muted)]">
                    解析模式
                  </label>
                  <select
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-3 py-2 text-sm"
                    value={v.parse_mode || "markdownv2"}
                    onChange={(e) =>
                      updateOne(item.key, { parse_mode: e.target.value })
                    }
                  >
                    <option value="markdownv2">MarkdownV2</option>
                    <option value="html">HTML</option>
                    <option value="markdown">Markdown (legacy)</option>
                  </select>
                </div>
              </CardBody>
            )}
          </Card>
        );
      })}
    </div>
  );
}

type KeywordReplySectionProps = {
  rules: KeywordReplyRule[];
  inherited?: boolean;
  onToggleInherited?: (checked: boolean) => void;
  onChange: (rules: KeywordReplyRule[]) => void;
};

export function KeywordReplySection({
  rules,
  inherited = false,
  onToggleInherited,
  onChange,
}: KeywordReplySectionProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<string[]>([]);

  function toggleExpand(id: string) {
    setExpandedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  const filteredRules = rules.filter((rule) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (rule.name || "").toLowerCase().includes(q) ||
      (rule.keywords || []).some((kw) => kw.toLowerCase().includes(q)) ||
      (rule.reply_text || "").toLowerCase().includes(q)
    );
  });

  function updateRule(id: string, patch: Partial<KeywordReplyRule>) {
    onChange(
      rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    );
  }

  function deleteRule(id: string) {
    onChange(rules.filter((rule) => rule.id !== id));
  }

  function addRule() {
    const newId = crypto.randomUUID();
    setExpandedIds((prev) => [...prev, newId]);
    onChange([
      ...rules,
      {
        id: newId,
        name: "",
        enabled: true,
        match_type: "fuzzy",
        keywords: [],
        case_sensitive: false,
        reply_text: "",
        buttons: [],
        parse_mode: "html",
        auto_delete_seconds: 0,
        cooldown_seconds: 0,
        skip_admins: true,
        trigger_count: 0,
        last_triggered_at: null,
      },
    ]);
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle>关键词回复</CardTitle>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              命中关键词后自动回复。管理员消息不触发。
            </p>
          </div>
          {onToggleInherited ? (
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] whitespace-nowrap cursor-pointer select-none">
              <input
                type="checkbox"
                checked={inherited}
                onChange={(e) => onToggleInherited(e.target.checked)}
                className="rounded border-[var(--border)]"
              />
              继承全局
            </label>
          ) : null}
        </div>
      </CardHeader>
      <CardBody className="space-y-4">
        {rules.length === 0 ? (
          <div className="rounded-md border border-dashed border-[var(--border)] bg-[var(--surface-2)] px-4 py-8 text-center text-sm text-[var(--text-muted)]">
            暂无规则
          </div>
        ) : null}
        {rules.length > 0 ? (
          <input
            type="text"
            placeholder="搜索规则名称、关键词、回复内容…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm w-full"
          />
        ) : null}
        {filteredRules.length === 0 && rules.length > 0 ? (
          <div className="rounded-md border border-dashed border-[var(--border)] bg-[var(--surface-2)] px-4 py-6 text-center text-sm text-[var(--text-muted)]">
            无匹配规则
          </div>
        ) : (
          filteredRules.map((rule, index) => {
            const isExpanded = expandedIds.includes(rule.id || `idx-${index}`);
            return (
              <div
                key={rule.id || index}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)]"
              >
                <div
                  className="flex flex-wrap items-center gap-2 cursor-pointer select-none px-4 py-2.5"
                  onClick={() => toggleExpand(rule.id || `idx-${index}`)}
                >
                  <span className="min-w-[220px] flex-1 truncate text-sm font-medium">
                    {rule.name || "未命名规则"}
                  </span>
                  <Badge tone={rule.enabled ? "info" : "default"}>
                    {rule.enabled ? "已启用" : "已停用"}
                  </Badge>
                  <Badge>{`命中 ${rule.trigger_count ?? 0}`}</Badge>
                  <Badge>{`最后触发 ${rule.last_triggered_at ? formatTime(rule.last_triggered_at) : "-"}`}</Badge>
                  <div className="ml-auto flex items-center gap-3">
                    <label
                      className="inline-flex items-center gap-2 text-sm text-[var(--text)]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Switch
                        checked={rule.enabled}
                        disabled={inherited}
                        onChange={(value) =>
                          updateRule(rule.id, { enabled: value })
                        }
                      />
                    </label>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={inherited}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteRule(rule.id);
                      }}
                      className="!px-2 !py-1 text-xs"
                    >
                      删除
                    </Button>
                    <span className="text-xs text-[var(--text-muted)] select-none">
                      {isExpanded ? "▼" : "▶"}
                    </span>
                  </div>
                </div>
                {isExpanded && (
                  <div className="px-4 pb-4 space-y-4">
                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          规则名称
                        </p>
                        <Input
                          disabled={inherited}
                          value={rule.name}
                          onChange={(e) =>
                            updateRule(rule.id, { name: e.target.value })
                          }
                          placeholder="规则名称"
                        />
                      </div>
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          状态
                        </p>
                        <div className="flex items-center gap-2">
                          <Badge tone={rule.enabled ? "info" : "default"}>
                            {rule.enabled ? "已启用" : "已停用"}
                          </Badge>
                          <Badge>{`命中 ${rule.trigger_count ?? 0}`}</Badge>
                          <Badge>{`最后触发 ${rule.last_triggered_at ? formatTime(rule.last_triggered_at) : "-"}`}</Badge>
                        </div>
                      </div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          匹配类型
                        </p>
                        <Select
                          disabled={inherited}
                          value={rule.match_type}
                          onChange={(e) =>
                            updateRule(rule.id, { match_type: e.target.value })
                          }
                          options={[
                            { label: "模糊", value: "fuzzy" },
                            { label: "精准", value: "exact" },
                            { label: "正则", value: "regex" },
                          ]}
                        />
                      </div>
                      <label className="flex items-center gap-3 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm">
                        <Switch
                          checked={rule.case_sensitive}
                          disabled={inherited}
                          onChange={(value) =>
                            updateRule(rule.id, { case_sensitive: value })
                          }
                        />
                        <span>大小写敏感</span>
                      </label>
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          解析模式
                        </p>
                        <Select
                          disabled={inherited}
                          value={rule.parse_mode || "markdownv2"}
                          onChange={(e) =>
                            updateRule(rule.id, { parse_mode: e.target.value })
                          }
                          options={[
                            { label: "MarkdownV2", value: "markdownv2" },
                            { label: "HTML", value: "html" },
                            { label: "Markdown", value: "markdown" },
                          ]}
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-medium text-[var(--text-muted)]">
                        关键词
                      </p>
                      <ArrayTextarea
                        disabled={inherited}
                        value={
                          Array.isArray(rule.keywords) ? rule.keywords : []
                        }
                        onChange={(raw) =>
                          updateRule(rule.id, {
                            keywords: parseArrayValue(
                              raw,
                              rule.match_type !== "regex",
                            ),
                          })
                        }
                        className="min-h-[110px] font-mono text-xs"
                        placeholder={"支持换行、,、，分隔\n例如：签到\n早安"}
                      />
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-medium text-[var(--text-muted)]">
                        回复内容
                      </p>
                      <Textarea
                        disabled={inherited}
                        value={rule.reply_text}
                        onChange={(e) =>
                          updateRule(rule.id, { reply_text: e.target.value })
                        }
                        className="min-h-[140px] font-mono text-xs"
                        placeholder="支持变量 {user} {group} {keyword}，HTML 格式可直接填网址无需转义句点"
                      />
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-medium text-[var(--text-muted)]">
                        链接按钮（可选）
                      </p>
                      <div className="space-y-2">
                        {(rule.buttons ?? []).map((button, btnIdx) => (
                          <div
                            key={btnIdx}
                            className="grid gap-2 md:grid-cols-[1fr_2fr_auto]"
                          >
                            <Input
                              disabled={inherited}
                              value={button.text}
                              onChange={(e) => {
                                const nextButtons = (rule.buttons ?? []).map(
                                  (b, i) =>
                                    i === btnIdx
                                      ? { ...b, text: e.target.value }
                                      : b,
                                );
                                updateRule(rule.id, { buttons: nextButtons });
                              }}
                              placeholder="按钮文字（如：前往发电）"
                            />
                            <Input
                              disabled={inherited}
                              value={button.url}
                              onChange={(e) => {
                                const nextButtons = (rule.buttons ?? []).map(
                                  (b, i) =>
                                    i === btnIdx
                                      ? { ...b, url: e.target.value }
                                      : b,
                                );
                                updateRule(rule.id, { buttons: nextButtons });
                              }}
                              placeholder="https://example.com"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={inherited}
                              onClick={() =>
                                updateRule(rule.id, {
                                  buttons: (rule.buttons ?? []).filter(
                                    (_, i) => i !== btnIdx,
                                  ),
                                })
                              }
                            >
                              删除
                            </Button>
                          </div>
                        ))}
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={inherited}
                          onClick={() =>
                            updateRule(rule.id, {
                              buttons: [
                                ...(rule.buttons ?? []),
                                { text: "", url: "" },
                              ],
                            })
                          }
                        >
                          + 添加按钮
                        </Button>
                      </div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          冷却秒数
                        </p>
                        <Input
                          disabled={inherited}
                          type="number"
                          value={rule.cooldown_seconds}
                          onChange={(e) =>
                            updateRule(rule.id, {
                              cooldown_seconds: Number(e.target.value) || 0,
                            })
                          }
                        />
                      </div>
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[var(--text-muted)]">
                          自动删除秒数
                        </p>
                        <Input
                          disabled={inherited}
                          type="number"
                          value={rule.auto_delete_seconds}
                          onChange={(e) =>
                            updateRule(rule.id, {
                              auto_delete_seconds: Number(e.target.value) || 0,
                            })
                          }
                        />
                      </div>
                    </div>

                    <div>
                      <label className="flex items-center gap-2 text-sm">
                        <Switch
                          checked={rule.skip_admins !== false}
                          disabled={inherited}
                          onChange={(v) =>
                            updateRule(rule.id, { skip_admins: v })
                          }
                        />
                        <span>不对管理员触发</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        <Button type="button" disabled={inherited} onClick={addRule}>
          + 添加规则
        </Button>
      </CardBody>
    </Card>
  );
}

export function ArrayTextarea({
  value,
  onChange,
  disabled,
  className,
  placeholder,
}: {
  value: string[];
  onChange: (raw: string) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
}) {
  // 维护原始字符串，让换行/逗号/全角逗号等"分隔符输入"留在文本里
  const [text, setText] = useState(() => formatArrayValue(value));
  // 标记最近一次从本地 onChange 推出的 array，用于去抖外部回流
  const lastEmitted = useRef<string[]>(Array.isArray(value) ? [...value] : []);

  useEffect(() => {
    const incoming = Array.isArray(value) ? value : [];
    // 只有当外部 array 与我最近 emit 的 array 不一致时才覆盖本地 text
    // （这样"本地打了分隔符 → emit 同样 array → 回流"不会清掉分隔符）
    const same =
      incoming.length === lastEmitted.current.length &&
      incoming.every((v, i) => v === lastEmitted.current[i]);
    if (!same) {
      lastEmitted.current = [...incoming];
      setText(formatArrayValue(incoming));
    }
  }, [value]);

  return (
    <Textarea
      disabled={disabled}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        // 同步记录 emit 出去的 array（parse 结果）
        lastEmitted.current = v
          .split(/[\n,，]/)
          .map((item) => item.trim())
          .filter(Boolean);
        onChange(v);
      }}
      className={className}
    />
  );
}

export function ModelRefSelect({
  value,
  disabled,
  options,
  placeholder,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  options: LLMModelOption[];
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  if (options.length === 0) {
    return (
      <Input
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <Select
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">请选择模型</option>
      {value && !options.some((option) => option.value === value) && <option value={value}>{value}（当前不可用）</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}

export function ModelRefListControl({
  value,
  disabled,
  options,
  onChange,
}: {
  value: string[];
  disabled?: boolean;
  options: LLMModelOption[];
  onChange: (value: string[]) => void;
}) {
  const [pending, setPending] = useState("");

  useEffect(() => {
    if (disabled) {
      setPending("");
    }
  }, [disabled]);

  const canAdd = pending.trim() !== "" && !value.includes(pending.trim());

  function addValue(nextValue?: string) {
    const raw = (nextValue ?? pending).trim();
    if (!raw || value.includes(raw)) {
      return;
    }
    onChange([...value, raw]);
    setPending("");
  }

  function removeValue(target: string) {
    onChange(value.filter((item) => item !== target));
  }

  function moveValue(index: number, delta: number) {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= value.length) {
      return;
    }
    const next = [...value];
    const [item] = next.splice(index, 1);
    next.splice(nextIndex, 0, item);
    onChange(next);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {value.length === 0 && (
          <span className="text-xs text-[var(--text-muted)]">
            暂无 fallback 模型
          </span>
        )}
        {value.map((item, index) => (
          <div
            key={`${item}-${index}`}
            className="flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs"
          >
            <span className="font-mono">{item}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || index === 0}
              onClick={() => moveValue(index, -1)}
            >
              ↑
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || index === value.length - 1}
              onClick={() => moveValue(index, 1)}
            >
              ↓
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => removeValue(item)}
            >
              删除
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2 md:flex-row">
        <div className="flex-1">
          <ModelRefSelect
            value={pending}
            disabled={disabled}
            options={options}
            placeholder="provider:model"
            onChange={setPending}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || !canAdd}
          onClick={() => addValue()}
        >
          添加
        </Button>
      </div>
    </div>
  );
}

function FieldControl({
  field,
  value,
  inherited,
  modelOptions,
  modelOptionsError,
  onChange,
}: {
  field: FieldDescriptor;
  value: unknown;
  inherited: boolean;
  modelOptions: LLMModelOption[];
  modelOptionsError: string | null;
  onChange: (field: FieldDescriptor, v: string | boolean | string[]) => void;
}) {
  if (field.kind === "switch") {
    return (
      <Switch
        checked={Boolean(value)}
        disabled={inherited}
        onChange={(v) => onChange(field, v)}
      />
    );
  }

  if (field.kind === "text") {
    return (
      <Input
        disabled={inherited}
        placeholder={field.placeholder}
        value={typeof value === "string" || value === null ? (value ?? "") : ""}
        onChange={(e) => onChange(field, e.target.value)}
      />
    );
  }

  if (field.kind === "number") {
    const numericValue =
      typeof value === "number"
        ? value
        : value == null || Number.isNaN(Number(value))
          ? ""
          : Number(value);
    return (
      <Input
        disabled={inherited}
        type="number"
        value={numericValue}
        onChange={(e) => onChange(field, e.target.value)}
      />
    );
  }

  if (field.kind === "textarea" || field.kind === "username-list") {
    return (
      <ArrayTextarea
        disabled={inherited}
        value={Array.isArray(value) ? (value as string[]) : []}
        onChange={(s) => onChange(field, s)}
        className="font-mono text-xs"
      />
    );
  }

  if (field.kind === "readonly-number") {
    const numericValue =
      typeof value === "number"
        ? value
        : value == null || Number.isNaN(Number(value))
          ? ""
          : Number(value);
    return (
      <Input
        disabled
        type="number"
        value={numericValue}
        aria-readonly="true"
      />
    );
  }

  if (field.kind === "template") {
    return (
      <Textarea
        disabled={inherited}
        placeholder={field.placeholder}
        value={typeof value === "string" || value === null ? (value ?? "") : ""}
        onChange={(e) => onChange(field, e.target.value)}
        className="min-h-[120px] font-mono text-xs"
      />
    );
  }

  if (field.kind === "select" && field.options) {
    return (
      <Select
        disabled={inherited}
        value={typeof value === "string" ? value : field.options[0]?.value}
        options={field.options}
        onChange={(e) => onChange(field, e.target.value)}
      />
    );
  }

  if (field.kind === "model-ref") {
    return (
      <div className="space-y-2">
        <ModelRefSelect
          value={typeof value === "string" ? value : ""}
          disabled={inherited}
          options={modelOptions}
          placeholder="provider:model"
          onChange={(nextValue) => onChange(field, nextValue)}
        />
        {modelOptionsError && (
          <p className="text-xs text-[var(--warning)]">
            模型列表加载失败，已降级为文本输入：{modelOptionsError}
          </p>
        )}
      </div>
    );
  }

  if (field.kind === "model-ref-list") {
    return (
      <div className="space-y-2">
        <ModelRefListControl
          value={Array.isArray(value) ? (value as string[]) : []}
          disabled={inherited}
          options={modelOptions}
          onChange={(nextValue) => onChange(field, nextValue)}
        />
        {modelOptionsError && (
          <p className="text-xs text-[var(--warning)]">
            模型列表加载失败，已降级为文本输入：{modelOptionsError}
          </p>
        )}
      </div>
    );
  }

  return null;
}

function getEffectiveValue(
  draft: Record<string, unknown>,
  mergedPolicy: GuardPolicy,
  path: string[],
) {
  return hasPath(draft, path)
    ? getPathValue(draft, path)
    : getPathValue(mergedPolicy, path);
}

function removePath(target: Record<string, unknown>, path: string[]) {
  const chain: Array<Record<string, unknown>> = [];
  let current: Record<string, unknown> | undefined = target;

  for (let i = 0; i < path.length - 1; i += 1) {
    if (!current) return;
    chain.push(current);
    current = current[path[i]] as Record<string, unknown> | undefined;
  }
  if (!current) return;

  delete current[path[path.length - 1]];

  for (let i = path.length - 2; i >= 0; i -= 1) {
    const parent = chain[i];
    const key = path[i];
    const value = parent[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value as Record<string, unknown>).length === 0
    ) {
      delete parent[key];
    }
  }
}

function formatStructuredValue(value: unknown) {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function renderWelcomePreview(
  templateValue: unknown,
  context: {
    groupTitle: string;
    groupId: number;
    memberCount: number;
    rulesLink: string;
  },
) {
  const esc = (v: string) =>
    v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  const template =
    typeof templateValue === "string" && templateValue.trim() !== ""
      ? templateValue
      : "🎉 欢迎 {user_mention} 加入 {group_title}！\n\n👋 看一下群规，交流愉快。\n\n🔗 群规：{rules_link}\n📱 有问题私聊管理员：{admin_list}";

  let result = esc(template);
  const replacements: Record<string, string> = {
    "{user_mention}": `<a href="tg://user?id=123456789" class="text-[var(--accent)]">示例用户</a>`,
    "{user_id}": "123456789",
    "{user_name}": "示例用户",
    "{group_title}": esc(context.groupTitle),
    "{group_id}": String(context.groupId),
    "{member_count}": String(context.memberCount),
    "{rules_link}": esc(context.rulesLink || "https://example.com/rules"),
    "{admin_list}": "@admin_one @admin_two",
    "{date}": "2026-04-19",
    "{time}": "02:45",
  };
  Object.entries(replacements).forEach(([k, v]) => {
    result = result.replaceAll(k, v);
  });
  return result.replaceAll("\n", "<br />");
}
