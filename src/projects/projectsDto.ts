import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** 列表视图，对应侧栏分类。 */
export type ProjectView = 'all' | 'recent' | 'favorites' | 'trash';

/** 列表排序字段。 */
export type ProjectSortField = 'updatedAt' | 'createdAt' | 'name';

/** 去掉首尾空白，非字符串原样返回以交给类型校验报错。 */
const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ListProjectsQueryDto {
  @IsOptional()
  @IsIn(['all', 'recent', 'favorites', 'trash'])
  view: ProjectView = 'all';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  keyword?: string;

  @IsOptional()
  @IsIn(['updatedAt', 'createdAt', 'name'])
  sort: ProjectSortField = 'updatedAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 24;
}

export class CreateProjectDto {
  @Transform(trimString)
  @IsString()
  @Length(1, 80, { message: '项目名称长度应为 1-80 个字符' })
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '项目描述不能超过 500 个字符' })
  description?: string;

  @IsObject({ message: '项目文档格式不正确' })
  document!: Record<string, unknown>;
}

export class SaveProjectDocumentDto {
  @IsObject({ message: '项目文档格式不正确' })
  document!: Record<string, unknown>;

  /** 前端打开项目时拿到的版本号，用于乐观锁比对。 */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

export class UpdateProjectDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, 80, { message: '项目名称长度应为 1-80 个字符' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '项目描述不能超过 500 个字符' })
  description?: string;

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;
}

export class DuplicateProjectDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, 80, { message: '项目名称长度应为 1-80 个字符' })
  name?: string;
}
