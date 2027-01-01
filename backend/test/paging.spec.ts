import { clampPage, likeText, MAX_PAGE, pageWithin, readPage } from '../src/common/paging';
import { parseOrderRef } from '../src/common/refs';

/** A list of `n` rows that carry the full count, like `count(*) over()`. */
const list = (n: number, size: number) => jest.fn(async (offset: number) => Array.from({ length: n }, (_, i) => ({ i, total: String(n) })).slice(offset, offset + size));

describe('pages of a list', () => {
  it('reads one page in one query', async () => {
    const read = list(23, 10);
    expect(await readPage('2', 10, read)).toMatchObject({ page: 2, pageSize: 10, total: 23, rows: { length: 10 } });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a page past the end gives the last one, never an empty list', async () => {
    expect(await readPage(3, 10, list(20, 10))).toMatchObject({ page: 2, total: 20, rows: { length: 10 } });
    expect(await readPage(900, 10, list(23, 10))).toMatchObject({ page: 3, total: 23, rows: { length: 3 } });
    expect(await readPage(2, 10, list(10, 10))).toMatchObject({ page: 1, total: 10, rows: { length: 10 } });
    expect(await readPage(4, 10, list(0, 10))).toEqual({ page: 1, pageSize: 10, total: 0, rows: [] });
    expect(pageWithin('7', 11, 5)).toBe(3);
  });

  it('public lists stop at the page cap', async () => {
    const read = list(5000, 10);
    expect(await readPage(99_999, 10, read, { max: MAX_PAGE })).toMatchObject({ page: MAX_PAGE });
    expect(clampPage('x')).toBe(1);
    expect(clampPage(1e6)).toBe(MAX_PAGE);
  });

  it('what people type is searched as it is', () => {
    expect(likeText(' 100%_a\\b ')).toBe('%100\\%\\_a\\\\b%');
  });

  it('an order number is understood in every way people write it', () => {
    for (const v of ['NX-1001', 'nx1001', '#NX-1001', '# RD-1001', 'RD-1001', '#1001', ' 1001 ']) expect(parseOrderRef(v)).toBe('1001');
  });
});
