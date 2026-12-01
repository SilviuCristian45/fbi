import { normalizePaginatedQuery } from './paginated-query.dto';

describe('normalizePaginatedQuery', () => {
  it('supports PascalCase query params sent by fbi-frontend', () => {
    expect(
      normalizePaginatedQuery({
        PageNumber: '2',
        PageSize: '12',
        Search: 'doe',
      }),
    ).toEqual({
      pageNumber: 2,
      pageSize: 12,
      search: 'doe',
    });
  });

  it('supports camelCase query params and defaults', () => {
    expect(normalizePaginatedQuery({ pageNumber: '3', pageSize: '25' })).toEqual(
      {
        pageNumber: 3,
        pageSize: 25,
        search: '',
      },
    );
    expect(normalizePaginatedQuery({})).toEqual({
      pageNumber: 1,
      pageSize: 10,
      search: '',
    });
  });
});
