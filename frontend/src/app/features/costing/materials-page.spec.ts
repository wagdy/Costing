import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import { CostingApi, MaterialCost, MaterialQuery, RawMaterialImportResult } from '../../core/costing/costing.api';
import { smartMatch } from '../shared/smart-search';
import { NotifyService } from '../../core/ui/notify.service';
import { Approvals } from './approvals';
import { MaterialHistoryDialog } from './material-history-dialog';
import { MaterialsPage } from './materials-page';
import { StockCardDialog } from './stock-card-dialog';
import { SheetImportData, SheetImportDialog } from './sheet-import-dialog';

const result: RawMaterialImportResult = {
  created: [{ row: 2, id: 'c', name: 'Chicken breast', category: 'Poultry', unit: 'Gram', purchaseUnit: 'kg', costPerPurchaseUnit: 185 }],
  updated: [],
  unchanged: 0,
  skipped: [],
  categoriesAdded: ['Poultry'],
};

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

// The server's side of the Raw materials screen, over a list held here: its directory (each
// category with its count), its pages (category, unit, station, search; by name; 25 a page), and the
// ids a query finds. A material with no station of its own is the shared station's, as on the server.
function fakeServer(list: MaterialCost[], stations: { id: string; isShared: boolean }[] = []) {
  const stationOf = (id: string | null | undefined) =>
    id && stations.some((s) => s.id === id) ? id : (stations.find((s) => s.isShared)?.id ?? '');
  const scoped = (q: MaterialQuery) =>
    list.filter((m) => (!q.categoryId || m.categoryId === q.categoryId) && smartMatch(q.search ?? '', m.name, m.code, m.category));
  const found = (q: MaterialQuery) =>
    scoped(q)
      .filter((m) => (!q.unit || m.unit === q.unit) && (!q.station || (q.station === '(no-station)' ? stationOf(m.kitchenStationId) === '' : stationOf(m.kitchenStationId) === q.station)))
      .sort((a, b) => a.name.localeCompare(b.name));
  const count = <K extends string>(rows: MaterialCost[], key: (m: MaterialCost) => K) =>
    rows.reduce<Record<string, number>>((all, m) => ({ ...all, [key(m)]: (all[key(m)] ?? 0) + 1 }), {});
  return {
    materialDirectory: vi.fn(() => {
      const categories = Object.entries(count(list, (m) => m.categoryId ?? 'general')).map(([id, n]) => ({
        id, name: list.find((m) => (m.categoryId ?? 'general') === id)?.category ?? 'General', count: n, stockValue: 0, needReorder: 0,
      }));
      return of({ total: list.length, stockValue: 0, categories });
    }),
    materialPage: vi.fn((q: MaterialQuery) => {
      const rows = found(q);
      const [page, size] = [q.page ?? 1, q.pageSize ?? 25];
      return of({
        items: rows.slice((page - 1) * size, page * size), total: rows.length, page, pageSize: size, stockValue: 0,
        units: count(scoped(q), (m) => m.unit), stations: count(scoped(q), (m) => stationOf(m.kitchenStationId)),
      });
    }),
    materialIds: vi.fn((q: MaterialQuery) => of(found(q).map((m) => m.id))),
  };
}

// The page rendered and settled, and every material's category opened (All).
async function openAll(fixture: { componentInstance: unknown; detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
  (fixture.componentInstance as Record<string, any>)['openCategory']('*');
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

describe('raw materials to and from Excel', () => {
  const materialDirectory = vi.fn();
  const rawMaterialsTemplate = vi.fn();
  const importRawMaterials = vi.fn();
  const exportRawMaterials = vi.fn();
  const open = vi.fn();
  const notify = { info: vi.fn(), error: vi.fn() };

  async function render() {
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: { materialDirectory, rawMaterialsTemplate, importRawMaterials, exportRawMaterials } },
        { provide: MatDialog, useValue: { open } },
        { provide: NotifyService, useValue: notify },
        { provide: Approvals, useValue: { refresh: vi.fn(), pendingFor: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, page: fixture.componentInstance as unknown as Record<string, any> };
  }

  beforeEach(() => {
    materialDirectory.mockReset().mockReturnValue(of({ total: 0, stockValue: 0, categories: [] }));
    rawMaterialsTemplate.mockReset().mockReturnValue(of(new Blob(['xlsx'])));
    importRawMaterials.mockReset().mockReturnValue(of(result));
    exportRawMaterials.mockReset().mockReturnValue(of(new Blob(['xlsx'])));
    open.mockReset().mockReturnValue({ afterClosed: () => of(true) });
    notify.info.mockReset();
    notify.error.mockReset();
  });

  it('offers the export and the import beside a new material', async () => {
    const { el } = await render();

    expect([...el.querySelectorAll('.toolbar:not(.smart) button')].map(text)).toEqual([
      'download Export Excelتصدير إلى إكسل',
      'upload_file Import Excelاستيراد من إكسل',
      'add New material',
    ]);
  });

  it('exports the list under the day it was written, and says so in both languages', async () => {
    const { page } = await render();
    let saved: HTMLAnchorElement | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved = this;
    });
    URL.createObjectURL = vi.fn(() => 'blob:export');
    URL.revokeObjectURL = vi.fn();

    await page['exportExcel']();

    expect(exportRawMaterials).toHaveBeenCalled();
    expect(saved!.download).toMatch(/^raw-materials-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(notify.info).toHaveBeenCalledWith('Raw materials exported to Excel. · تم تصدير الخامات إلى إكسل.');
    expect(page['busy']()).toBe(false);

    exportRawMaterials.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
    await page['exportExcel']();
    expect(notify.error).toHaveBeenCalledWith(expect.anything(), 'The raw materials could not be exported. · تعذّر تصدير الخامات.');
    click.mockRestore();
  });

  it('imports in the dialog, its template and upload the raw materials’, and reads the list again when it changed it', async () => {
    const { page } = await render();

    await page['importExcel']();

    expect(open).toHaveBeenCalledWith(SheetImportDialog, expect.objectContaining({ width: '760px' }));
    const data = open.mock.lastCall![1].data as SheetImportData;
    expect([data.title.en, data.templateName, data.noun.many]).toEqual(['Import raw materials from Excel', 'raw-materials-template.xlsx', 'materials']);
    const file = new File(['xlsx'], 'materials.xlsx');
    data.upload(file).subscribe();
    data.template().subscribe();
    expect(importRawMaterials).toHaveBeenCalledWith(file);
    expect(rawMaterialsTemplate).toHaveBeenCalled();
    expect(materialDirectory).toHaveBeenCalledTimes(2);

    // Closed with nothing changed: not read again.
    open.mockReturnValue({ afterClosed: () => of(false) });
    await page['importExcel']();
    expect(materialDirectory).toHaveBeenCalledTimes(2);
  });
});

describe('changing a material', () => {
  const materialDirectory = vi.fn();
  const saveMaterial = vi.fn();
  const changeMaterialUnit = vi.fn();
  const open = vi.fn();
  const notify = { info: vi.fn(), error: vi.fn() };
  const approvals = { refresh: vi.fn(), pendingFor: vi.fn(), requested: vi.fn() };
  const tomatoes = { id: 'tomatoes', name: 'Tomatoes', unit: 'Gram' } as unknown as MaterialCost;
  const details = { name: 'Tomatoes', code: null, categoryId: 'veg', defaultYieldPercent: 100, purchaseUnit: 'kg', purchaseUnitSize: 1000, costPerPurchaseUnit: null, reorderLevel: 1000 };
  const unitChange = { requestId: 'r1', unit: 'Piece', oneNewIsOld: 60, purchaseUnit: 'crate', purchaseUnitSize: 100, costPerPurchaseUnit: null, reorderLevel: null, reason: null };

  async function render(closedWith: unknown) {
    open.mockReturnValue({ afterClosed: () => of(closedWith) });
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: { materialDirectory, saveMaterial, changeMaterialUnit } },
        { provide: MatDialog, useValue: { open } },
        { provide: NotifyService, useValue: notify },
        { provide: Approvals, useValue: approvals },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    return fixture.componentInstance as unknown as Record<string, any>;
  }

  beforeEach(() => {
    materialDirectory.mockReset().mockReturnValue(of({ total: 0, stockValue: 0, categories: [] }));
    saveMaterial.mockReset().mockReturnValue(of({}));
    changeMaterialUnit.mockReset();
    notify.info.mockReset();
    notify.error.mockReset();
    approvals.pendingFor.mockReset();
    approvals.requested.mockReset();
  });

  it('saves its details, then changes its unit: at once for a manager', async () => {
    changeMaterialUnit.mockReturnValue(of({ outcome: 'Applied', request: { id: 'r1' } }));
    const page = await render({ material: details, unitChange });

    await page['edit'](tomatoes);

    expect(saveMaterial).toHaveBeenCalledWith('tomatoes', details);
    expect(changeMaterialUnit).toHaveBeenCalledWith('tomatoes', unitChange);
    expect(saveMaterial.mock.invocationCallOrder[0]).toBeLessThan(changeMaterialUnit.mock.invocationCallOrder[0]);
    expect(notify.info).toHaveBeenCalledWith('Tomatoes saved, counted in pieces now.');
  });

  it('says an accountant’s change went to a manager', async () => {
    const request = { id: 'r1', module: 'RawMaterial', action: 'Update' };
    changeMaterialUnit.mockReturnValue(of({ outcome: 'Requested', request }));
    const page = await render({ material: details, unitChange });

    await page['edit'](tomatoes);

    expect(approvals.requested).toHaveBeenCalledWith({ outcome: 'Requested', request });
  });

  it('keeps the details saved and says why when the unit is refused', async () => {
    changeMaterialUnit.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { errors: ['Tomatoes is counted in pieces already.'] } })));
    const page = await render({ material: details, unitChange });

    await page['edit'](tomatoes);

    expect(saveMaterial).toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledWith(null, 'Tomatoes was saved, but its unit was not changed: Tomatoes is counted in pieces already.');
  });

  it('sends no unit change when the unit stayed, and nothing while a request about it waits', async () => {
    const page = await render({ material: details, unitChange: null });
    await page['edit'](tomatoes);
    expect(changeMaterialUnit).not.toHaveBeenCalled();
    expect(notify.info).toHaveBeenCalledWith('Tomatoes saved.');

    approvals.pendingFor.mockReturnValue({ action: 'Update', module: 'RawMaterial' });
    open.mockClear();
    await page['edit'](tomatoes);
    expect(open).not.toHaveBeenCalled();
    expect(notify.info).toHaveBeenCalledWith('Tomatoes: change requested, waiting for a manager. It can be changed once that is decided.');
  });
});

describe('a material’s purchase history from its row', () => {
  it('is a button on each bought material, not a prep item, and opens the card', async () => {
    const open = vi.fn();
    const row = (id: string, name: string, kind: 'Purchased' | 'Prep') =>
      ({ id, name, kind, code: null, category: null, unit: 'Gram', purchaseUnit: 'kg', purchaseUnitSize: 1000, costPerPurchaseUnit: null,
        defaultYieldPercent: 100, quantityOnHand: 0, stockValue: null, lastPurchaseCostPerPurchaseUnit: null }) as unknown as MaterialCost;
    const tomatoes = row('tomatoes', 'Tomatoes', 'Purchased');
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: fakeServer([tomatoes, row('sauce', 'Tomato sauce', 'Prep')]) },
        { provide: MatDialog, useValue: { open } },
        { provide: NotifyService, useValue: { info: vi.fn(), error: vi.fn() } },
        { provide: Approvals, useValue: { refresh: vi.fn(), pendingFor: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    await openAll(fixture);
    const el = fixture.nativeElement as HTMLElement;

    expect([...el.querySelectorAll('[aria-label^="Purchase history of"]')].map((b) => b.getAttribute('aria-label'))).toEqual(['Purchase history of Tomatoes']);
    el.querySelector<HTMLButtonElement>('[aria-label="Purchase history of Tomatoes"]')!.click();
    expect(open).toHaveBeenCalledWith(MaterialHistoryDialog, { data: tomatoes, width: '960px', maxWidth: '95vw' });
    // The row's own click, which opens the material to change, is not set off.
    expect(open).toHaveBeenCalledTimes(1);

    // Every material and prep item has its stock card: each movement, its balance and average after.
    expect([...el.querySelectorAll('[aria-label^="Stock card of"]')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Stock card of Tomato sauce', 'Stock card of Tomatoes',
    ]);
    el.querySelector<HTMLButtonElement>('[aria-label="Stock card of Tomato sauce"]')!.click();
    expect(open).toHaveBeenLastCalledWith(StockCardDialog, expect.objectContaining({ data: { id: 'sauce', name: 'Tomato sauce' }, width: '1180px' }));
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe('a daily critical item (جرد يومي سريع), starred from its row', () => {
  it('is starred and unstarred in place, saying so, without opening the material', async () => {
    const open = vi.fn();
    const info = vi.fn();
    const setSpotCheck = vi.fn((_id: string, isSpotCheckItem: boolean) => of({ isSpotCheckItem }));
    const beef = { id: 'beef', name: 'Beef', kind: 'Purchased', code: null, category: null, unit: 'Gram', purchaseUnit: 'kg', purchaseUnitSize: 1000,
      costPerPurchaseUnit: null, defaultYieldPercent: 100, quantityOnHand: 0, stockValue: null, lastPurchaseCostPerPurchaseUnit: null,
      isSpotCheckItem: false } as unknown as MaterialCost;
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: { ...fakeServer([beef]), setSpotCheck } },
        { provide: MatDialog, useValue: { open } },
        { provide: NotifyService, useValue: { info, error: vi.fn() } },
        { provide: Approvals, useValue: { refresh: vi.fn(), pendingFor: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    await openAll(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const star = () => el.querySelector<HTMLButtonElement>('[aria-label="Daily critical item: Beef"]')!;

    star().click();
    await vi.waitFor(() => expect(star().getAttribute('aria-pressed')).toBe('true'));
    expect(setSpotCheck).toHaveBeenCalledWith('beef', true);
    expect(info).toHaveBeenLastCalledWith('Beef is counted every day now. · أُضيف للجرد اليومي.');

    star().click();
    await vi.waitFor(() => expect(star().getAttribute('aria-pressed')).toBe('false'));
    expect(setSpotCheck).toHaveBeenLastCalledWith('beef', false);
    expect(info).toHaveBeenLastCalledWith('Beef is off the daily count. · أُزيل من الجرد اليومي.');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('a material’s kitchen station (القسم التشغيلي)', () => {
  const material = (id: string, name: string, kitchenStationId: string | null) =>
    ({ id, name, kind: 'Purchased', code: null, category: 'Meat', categoryId: 'meat', unit: 'Gram', purchaseUnit: 'kg', purchaseUnitSize: 1000,
      costPerPurchaseUnit: null, defaultYieldPercent: 100, quantityOnHand: 0, stockValue: null, lastPurchaseCostPerPurchaseUnit: null,
      kitchenStationId }) as unknown as MaterialCost;
  const stations = [
    { id: 'grill', name: 'Grill', nameAr: 'المشويات', code: 'GRILL', displayOrder: 1, targetVarianceTolerancePercent: null, isActive: true, isShared: false, materials: 1, recipes: 0 },
    { id: 'bar', name: 'Bar & Barista', nameAr: null, code: 'BAR', displayOrder: 5, targetVarianceTolerancePercent: 2, isActive: true, isShared: false, materials: 0, recipes: 0 },
    { id: 'shared', name: 'Shared / General', nameAr: 'خامات مشتركة', code: 'SHARED', displayOrder: 7, targetVarianceTolerancePercent: null, isActive: true, isShared: true, materials: 0, recipes: 0 },
  ];

  it('is filtered by, set in its row and given to every material shown at once', async () => {
    const info = vi.fn();
    const list = [material('beef', 'Beef', 'grill'), material('milk', 'Milk', null), material('coffee', 'Coffee', null)];
    const assignMaterialsStation = vi.fn((ids: string[], stationId: string | null) => {
      list.forEach((m) => ids.includes(m.id) && (m.kitchenStationId = stationId));
      return of({ assigned: ids.length, stationId });
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: { ...fakeServer(list, stations), stations: () => of(stations), assignMaterialsStation } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        { provide: NotifyService, useValue: { info, error: vi.fn() } },
        { provide: Approvals, useValue: { refresh: vi.fn(), pendingFor: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    await openAll(fixture);
    const page = fixture.componentInstance as unknown as Record<string, any>;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    // None given is the shared station's.
    expect(page['stationFilters']().map((o: { label: string; count: number }) => `${o.label} (${o.count})`)).toEqual([
      'All · الكل (3)', 'Grill · المشويات (1)', 'Shared / General · خامات مشتركة (2)',
    ]);
    page['station'].set('shared');
    await settle();
    expect(page['shown']().map((m: MaterialCost) => m.name)).toEqual(['Coffee', 'Milk']);

    // Every material shown, on every page, given the bar at once.
    await page['setStationForAll']('bar');
    expect(assignMaterialsStation).toHaveBeenCalledWith(['coffee', 'milk'], 'bar');
    expect(info).toHaveBeenLastCalledWith('2 materials: Bar & Barista.');
    page['station'].set('bar');
    await settle();
    expect(page['shown']().map((m: MaterialCost) => m.name)).toEqual(['Coffee', 'Milk']);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[aria-label="Station of Coffee"]')).not.toBeNull();
  });
});

describe('the raw materials, a category and a page at a time', () => {
  const material = (i: number, categoryId: string, category: string) =>
    ({ id: `m${i}`, name: `${category} ${String(i).padStart(2, '0')}`, kind: 'Purchased', code: `RM-${i}`, category, categoryId, unit: 'Gram',
      purchaseUnit: 'kg', purchaseUnitSize: 1000, costPerPurchaseUnit: 10, defaultYieldPercent: 100, quantityOnHand: 0, stockValue: 0,
      lastPurchaseCostPerPurchaseUnit: null }) as unknown as MaterialCost;
  // 30 dry goods and 2 barista items.
  const list = [...Array.from({ length: 30 }, (_, i) => material(i + 1, 'dry', 'Dry')), material(31, 'barista', 'Barista'), material(32, 'barista', 'Barista')];

  async function render() {
    const server = fakeServer(list);
    TestBed.configureTestingModule({
      providers: [
        { provide: CostingApi, useValue: server },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        { provide: NotifyService, useValue: { info: vi.fn(), error: vi.fn() } },
        { provide: Approvals, useValue: { refresh: vi.fn(), pendingFor: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(MaterialsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const rows = () => [...el.querySelectorAll('tbody tr td:nth-child(2)')].map(text);
    return { el, page: fixture.componentInstance as unknown as Record<string, any>, server, settle, rows };
  }

  it('opens on its categories, with their counts, and asks for no rows until one is chosen', async () => {
    const { el, server, rows } = await render();
    expect([...el.querySelectorAll('.dir-card strong')].map(text)).toEqual(['All materials · كل الخامات', 'Dry', 'Barista']);
    expect(text(el.querySelectorAll('.dir-card')[1])).toContain('30 materials');
    expect(rows()).toEqual([]);
    expect(server.materialPage).not.toHaveBeenCalled();
  });

  it('shows a category 25 a page, then the next page, and back to the categories', async () => {
    const { el, server, settle, rows } = await render();
    el.querySelectorAll<HTMLButtonElement>('.dir-card')[1].click();
    await settle();
    expect(server.materialPage).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: 'dry', page: 1, pageSize: 25 }));
    expect(rows().length).toBe(25);
    expect(text(el.querySelector('.pager')!)).toContain('1–25 of 30');

    [...el.querySelectorAll<HTMLButtonElement>('.pager button')].find((b) => text(b).includes('Next'))!.click();
    await settle();
    expect(rows()).toEqual(['Dry 26', 'Dry 27', 'Dry 28', 'Dry 29', 'Dry 30']);

    el.querySelector<HTMLButtonElement>('.toolbar .back')!.click();
    await settle();
    expect(rows()).toEqual([]);
    expect(el.querySelectorAll('.dir-card').length).toBe(3);
  });

  it('searches every category from the top, once the typing stops, and clearing it goes back', async () => {
    const { page, server, settle, rows } = await render();
    page['search'].set('barista');
    await vi.waitFor(async () => {
      await settle();
      expect(rows()).toEqual(['Barista 31', 'Barista 32']);
    });
    expect(server.materialPage).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'barista', categoryId: null }));
    page['search'].set('');
    await settle();
    expect(rows()).toEqual([]);
  });
});

