import { ApiPropertyOptional } from '@nestjs/swagger';

export interface ParsedPaginatedQuery {
  pageNumber: number;
  pageSize: number;
  search: string;
}

/**
 * Compatibil cu binding-ul case-insensitive din ASP.NET Core:
 * accepta atat PageNumber/PageSize/Search (trimis de fbi-frontend)
 * cat si pageNumber/pageSize/search.
 */
export class PaginatedQueryDto {
  @ApiPropertyOptional({ default: 1 })
  PageNumber?: number;

  @ApiPropertyOptional({ default: 10 })
  PageSize?: number;

  @ApiPropertyOptional({ default: '' })
  Search?: string;

  pageNumber?: number;
  pageSize?: number;
  search?: string;
}

export function normalizePaginatedQuery(
  raw: Record<string, any> = {},
): ParsedPaginatedQuery {
  const lowerMap: Record<string, any> = {};
  for (const [key, value] of Object.entries(raw)) {
    lowerMap[key.toLowerCase()] = value;
  }

  const parsedPage = Number(lowerMap['pagenumber']);
  const parsedSize = Number(lowerMap['pagesize']);

  const pageNumber =
    Number.isFinite(parsedPage) && parsedPage >= 1
      ? Math.floor(parsedPage)
      : 1;
  const pageSize =
    Number.isFinite(parsedSize) && parsedSize >= 1
      ? Math.floor(parsedSize)
      : 10;
  const search =
    typeof lowerMap['search'] === 'string' ? lowerMap['search'] : '';

  return { pageNumber, pageSize, search };
}
