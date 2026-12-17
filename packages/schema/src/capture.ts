import type { CaptureMethod, ContentFormat, Platform, SourceOrigin, SourceType, UnitRole } from './entities';

/**
 * 采集层 → 存储层的交换格式（与平台无关）。
 * 采集层负责把平台节点树归一化为“问—答”单元；存储层负责分配本地 ID、去重、版本与留存。
 */
export interface CapturedUnit {
  external_key: string;
  external_ids: string[];
  /** 父单元的 external_key；根单元为 null */
  parent_external_key: string | null;
  role: UnitRole;
  content_md: string;
  content_format: ContentFormat;
  model_name: string | null;
  /** 网页摘录作者（如 GitHub 楼层作者），可省略 */
  author?: string | null;
  platform_created_at: number | null;
}

export interface CapturedConversation {
  platform: Platform;
  source_type: SourceType;
  external_id: string;
  title: string;
  source_url: string;
  method: CaptureMethod;
  /**
   * 是否为完整会话（接口拉取 / 导出包）。只有完整采集时，
   * 本地已有但本次未出现的单元才会被标记为 replaced；DOM 部分采集不做此判断。
   */
  complete: boolean;
  current_leaf_key: string | null;
  /** 父单元在前（存储层按顺序解析 parent） */
  units: CapturedUnit[];
  /** 归一化规则版本，写入原始数据快照 */
  normalizer_version: string;
  /** 出处；省略表示自己采集 */
  origin?: SourceOrigin;
}

export interface UpsertResult {
  source_id: string;
  created_source: boolean;
  inserted: number;
  updated: number;
  unchanged: number;
  replaced: number;
}
