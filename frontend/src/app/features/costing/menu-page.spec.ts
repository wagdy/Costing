import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { CostingApi, RecipeCostCard } from '../../core/costing/costing.api';
import { Menu, MenuAddOn, MenuItem, MenuItemsQuery, MenuSalesApi } from '../../core/costing/menu-sales.api';
import { smartMatch } from '../shared/smart-search';
import { NotifyService } from '../../core/ui/notify.service';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { AddOnDialog } from './add-on-dialog';
import { ManageCategoriesDialog, MenuCategoryDeleteDialog } from './menu-categories';
import { MenuItemDialog, MenuPage } from './menu-page';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

function item(overrides: Partial<MenuItem>): MenuItem {
  return {
    id: 1, name: 'Item', nameAr: null, category: 'Pizza', price: 0, isPriceBasedOnAddons: false, isAvailable: true, isDeleted: false,
    sizes: [], addOnIds: [], ...overrides,
  };
}
const margherita = item({
  id: 6101, name: 'Margherita', nameAr: 'مارجريتا', sizes: [{ id: 1, name: 'Medium', nameAr: null, price: 160 }, { id: 2, name: 'Large', nameAr: 'كبير', price: 180 }],
  addOnIds: [3],
});
const lemonade = item({ id: 20, name: 'Lemonade', category: 'Drinks', price: 30, isAvailable: false });
const grill = item({ id: 30, name: 'Mixed grill', category: 'Grill', isPriceBasedOnAddons: true, isDeleted: true });
const menu: Menu = {
  categories: [
    { id: 1, name: 'Pizza', nameAr: 'بيتزا', displayOrder: 0, items: 1 },
    { id: 2, name: 'Drinks', nameAr: null, displayOrder: 1, items: 1 },
    { id: 3, name: 'Grill', nameAr: null, displayOrder: 2, items: 0 },
  ],
  items: [margherita, lemonade, grill],
  addOns: [
    {
      id: 3, name: 'Cheese', nameAr: 'جبنة', price: 15, isDeleted: false,
      soldOn: { allItems: false, categoryIds: [1], categories: ['Pizza'], itemIds: [20], items: 2 },
    },
  ],
};
// The cheese's costing card: its recipe, 6 a portion against 15, so 40% (above the target).
const cheeseCard = {
  targetKind: 'AddOn', catalogItemId: 3, variantId: null, itemCode: 'A3', recipe: 'Extra cheese', recipeName: 'Extra cheese', recipeAr: null,
  hasRecipe: true, costPerPortion: 6, foodCostPercentActual: 40, status: 'AboveTarget',
} as unknown as RecipeCostCard;

// The server's side of the Menu screen over the items held here: the menu without its items, and
// its items a page at a time (a category, a search, the deleted ones only), in the menu's order.
let served: MenuItem[] = menu.items;
const menuItems = (q: MenuItemsQuery) => {
  const rows = served.filter(
    (i) => i.isDeleted === !!q.deleted && (!q.category || i.category === q.category) && smartMatch(q.search ?? '', i.name, i.nameAr, i.id, i.category),
  );
  const [page, size] = [q.page ?? 1, q.pageSize ?? 25];
  return of({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, pageSize: size, deleted: served.filter((i) => i.isDeleted).length });
};

describe('the menu', () => {
  const api = {
    menuSummary: vi.fn(), menuItems: vi.fn(menuItems), importMenu: vi.fn(), deleteItem: vi.fn(), restoreItem: vi.fn(), deleteAddOn: vi.fn(), exportMenu: vi.fn(),
  };
  const costing = { menu: vi.fn() };
  const notify = { info: vi.fn(), error: vi.fn() };
  const open = vi.fn();

  async function render(canChange = true) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: MenuSalesApi, useValue: api },
        { provide: CostingApi, useValue: costing },
        { provide: AuthService, useValue: { me: () => null, can: () => canChange } },
        { provide: NotifyService, useValue: notify },
        { provide: MatDialog, useValue: { open } },
      ],
    });
    const fixture = TestBed.createComponent(MenuPage);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const rows = () => {
      fixture.detectChanges();
      // Its code, name, category, price, sizes (each its own line) and add-ons.
      return [...el.querySelectorAll('table[aria-label="Menu items"] tbody tr')].map((r) =>
        [...r.querySelectorAll('td')].slice(0, 6).map((td, i) => (i === 4 ? [...td.querySelectorAll('div')].map(text).join(' | ') || text(td) : text(td))),
      );
    };
    const page = fixture.componentInstance as unknown as Record<string, any>;
    // Every category's items (All).
    const openAll = async () => {
      page['openCategory']('*');
      await settle();
    };
    return { el, rows, page, settle, openAll };
  }

  beforeEach(() => {
    served = menu.items;
    api.menuSummary.mockReset().mockReturnValue(of({ ...menu, items: [] }));
    api.menuItems.mockClear();
    api.importMenu.mockReset();
    api.restoreItem.mockReset().mockReturnValue(of(grill));
    api.deleteItem.mockReset().mockReturnValue(of(lemonade));
    api.deleteAddOn.mockReset().mockReturnValue(of(menu.addOns[0]));
    api.exportMenu.mockReset().mockReturnValue(of(new Blob(['xlsx'])));
    costing.menu.mockReset().mockReturnValue(of([cheeseCard]));
    notify.info.mockReset();
    notify.error.mockReset();
    open.mockReset();
  });

  it('opens on its categories with their counts, and asks for no items until one is chosen', async () => {
    const { el, rows } = await render();

    expect([...el.querySelectorAll('.dir-card strong')].map(text)).toEqual(['All items · كل الأصناف', 'Pizza', 'Drinks', 'Grill']);
    expect(text(el.querySelectorAll('.dir-card')[1])).toContain('1 item');
    expect(rows()).toEqual([]);
    // Only how many are deleted is asked for, for the toggle.
    expect(api.menuItems).toHaveBeenCalledTimes(1);
    expect(api.menuItems).toHaveBeenCalledWith({ deleted: true, pageSize: 1 });
    expect(text(el.querySelector('.show-deleted')!)).toContain('Show deleted · المحذوفة (1)');
    // No second row of the categories: each card is edited or deleted where it is; All items is not one.
    expect(el.querySelector('.categories')).toBeNull();
    expect([...el.querySelectorAll('.dir-cell')].map((c) => [...c.querySelectorAll('.dir-actions button')].map((b) => b.getAttribute('aria-label')))).toEqual([
      ['Edit Pizza', 'Delete Pizza'], ['Edit Drinks', 'Delete Drinks'], ['Edit Grill', 'Delete Grill'],
    ]);
    expect(el.querySelector('.dir-card.all')!.closest('.dir-cell')).toBeNull();
    expect([...el.querySelectorAll('.toolbar button')].map(text).filter((t) => /Manage categories|Export Excel|Template|Import/.test(t)).map((t) => t.replace(/^\w+ /, ''))).toEqual([
      'Manage categories إدارة الأقسام', 'Export Excel تصدير إلى إكسل', 'Template النموذج', 'Import استيراد',
    ]);
  });

  it('lists each item by its code, its sizes by theirs, priced by its own or its add-ons, the deleted ones behind their toggle', async () => {
    const { el, rows, page, settle, openAll } = await render();
    await openAll();

    expect(rows()).toEqual([
      ['6101', 'Margheritaمارجريتا', 'Pizza', '—', '6101-1 · Medium · L.E 160.00 | 6101-2 · Large · L.E 180.00', 'Cheese'],
      ['20', 'LemonadeNot on saleغير متاح', 'Drinks', 'L.E 30.00', '—', '—'],
    ]);
    page['showDeleted'].set(true);
    await settle();
    expect(rows()).toEqual([['30', 'Mixed grillDeletedمحذوف', 'Grill', 'By add-ons', '—', '—']]);
    // Each add-on by its code, its names, the recipe it sells by, its cost, price and food cost, and where it is sold.
    expect([...el.querySelectorAll('table[aria-label="Add-ons"] tbody td')].slice(0, 7).map(text)).toEqual([
      'A3', 'Cheeseجبنة', 'Extra cheese', 'L.E 6.00', 'L.E 15.00', '40.0%', 'Pizza, 1 item',
    ]);
    expect(el.querySelector('table[aria-label="Add-ons"] td.over')).not.toBeNull();
  });

  it('makes and changes an add-on in its own dialog, and deletes one only once asked, never with the browser\'s prompts', async () => {
    const prompt = vi.spyOn(window, 'prompt');
    const confirm = vi.spyOn(window, 'confirm');
    const { page } = await render();

    open.mockReturnValue({ afterClosed: () => of(undefined) });
    await page['editAddOn']();
    expect(open).toHaveBeenLastCalledWith(AddOnDialog, expect.objectContaining({ data: { addOn: undefined } }));
    await page['editAddOn'](menu.addOns[0]);
    expect(open).toHaveBeenLastCalledWith(AddOnDialog, expect.objectContaining({ data: { addOn: menu.addOns[0] } }));

    // Saved in the dialog: said, and the menu read again.
    open.mockReturnValue({ afterClosed: () => of({ ...menu.addOns[0], id: 8, name: 'Fries' } as MenuAddOn) });
    await page['editAddOn']();
    expect(notify.info).toHaveBeenCalledWith('Fries saved, as A8.');

    // Delete: Cancel keeps it; confirmed, it goes.
    open.mockReturnValue({ afterClosed: () => of(false) });
    await page['deleteAddOn'](menu.addOns[0]);
    expect(open).toHaveBeenLastCalledWith(ConfirmDialog, expect.anything());
    expect(api.deleteAddOn).not.toHaveBeenCalled();
    open.mockReturnValue({ afterClosed: () => of(true) });
    await page['deleteAddOn'](menu.addOns[0]);
    expect(api.deleteAddOn).toHaveBeenCalledWith(3);

    // An item too: asked in a dialog first.
    open.mockReturnValue({ afterClosed: () => of(true) });
    await page['remove'](lemonade);
    expect(api.deleteItem).toHaveBeenCalledWith(20);
    expect(prompt).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('manages the categories in their own dialogs, and exports the menu as it is', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:menu');
    URL.revokeObjectURL = vi.fn();
    const { el, page, settle } = await render();

    open.mockReturnValue({ afterClosed: () => of(false) });
    [...el.querySelectorAll<HTMLButtonElement>('.toolbar button')].find((b) => text(b).includes('Manage categories'))!.click();
    expect(open).toHaveBeenLastCalledWith(ManageCategoriesDialog, expect.objectContaining({ data: { from: 'menu' } }));

    open.mockReturnValue({ afterClosed: () => of(undefined) });
    (el.querySelector('.dir-cell .dir-actions button[aria-label="Delete Pizza"]') as HTMLButtonElement).click();
    expect(open).toHaveBeenLastCalledWith(MenuCategoryDeleteDialog, expect.objectContaining({ data: { category: menu.categories[0], categories: menu.categories } }));

    await page['exportExcel']();
    expect(api.exportMenu).toHaveBeenCalledWith(false);
    expect(URL.createObjectURL).toHaveBeenCalled();
    page['showDeleted'].set(true);
    await settle();
    await page['exportExcel']();
    expect(api.exportMenu).toHaveBeenLastCalledWith(true);
  });

  it('pages a long category 25 at a time', async () => {
    served = Array.from({ length: 30 }, (_, i) => item({ id: 100 + i, name: `Pizza ${i + 1}` }));
    const { el, rows, page, settle } = await render();
    page['openCategory']('Pizza');
    await settle();
    expect(rows().length).toBe(25);
    expect(api.menuItems).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'Pizza', page: 1, pageSize: 25 }));
    page['pageNumber'].set(2);
    await settle();
    expect(rows().map((r) => r[0])).toEqual(['125', '126', '127', '128', '129']);
    expect(text(el.querySelector('.pager')!)).toContain('26–30 of 30');
  });

  it('finds an item by its name, its Arabic name or its code, in every category, then in a category', async () => {
    const { rows, page, settle } = await render();

    page['query'].set('مارج');
    await vi.waitFor(async () => {
      await settle();
      expect(rows().map((r) => r[0])).toEqual(['6101']);
    });
    page['query'].set('20');
    await vi.waitFor(async () => {
      await settle();
      expect(rows().map((r) => r[0])).toEqual(['20']);
    });
    page['openCategory']('Drinks');
    await settle();
    expect(rows().map((r) => r[0])).toEqual(['20']);
    expect(page['categoryFilters']().map((f: { label: string; count: number }) => `${f.label} ${f.count}`)).toEqual([
      'All · الكل 2', 'Pizza 1', 'Drinks 1', 'Grill 0',
    ]);
  });

  it('brings a deleted item back, and says what an import added, changed and left out', async () => {
    api.importMenu.mockReturnValue(of({ added: 2, updated: 1, categoriesAdded: 1, skipped: [{ row: 7, name: 'Soup', reason: 'Give it a price.' }] }));
    const { el, page } = await render();

    await page['restore'](grill);
    expect(api.restoreItem).toHaveBeenCalledWith(30);
    expect(notify.info).toHaveBeenCalledWith('Mixed grill is back on the menu.');

    const input = { files: [new File(['x'], 'menu.xlsx')], value: 'C:\\fakepath\\menu.xlsx' } as unknown as HTMLInputElement;
    await page['import']({ target: input } as unknown as Event);
    TestBed.tick();
    expect(input.value).toBe('');
    expect(text(el.querySelector('[role=status]')!)).toBe('2 added, 1 changed, 1 new categories.Row 7 · Soup: Give it a price.');
  });

  it('shows the menu, and changes nothing, for whoever may not change it', async () => {
    const { el } = await render(false);

    expect(el.querySelectorAll('tbody button')).toHaveLength(0);
    expect(el.querySelector('.dir-actions')).toBeNull();
    // Reading it, it can still be exported.
    expect([...el.querySelectorAll('.toolbar > button')].map(text)).toEqual(['table_view Export Excel تصدير إلى إكسل']);
  });

  it('marks a combo offer and sends its changes to Recipes, never changing it here', async () => {
    const duo = item({ id: 9001, name: 'Burger duo', category: 'Combos & offers', price: 250, comboOfferId: 'duo' });
    served = [...menu.items, duo];
    const { el, openAll } = await render();
    await openAll();
    const row = [...el.querySelectorAll('tbody tr')].find((r) => text(r).includes('Burger duo'))!;
    expect(text(row)).toContain('Comboعرض مجمع');
    expect(row.querySelectorAll('button')).toHaveLength(0);
    expect(row.querySelector('a')!.getAttribute('href')).toBe('/costing/recipes/combos');
  });
});

describe('an item of the menu', () => {
  const addItem = vi.fn();
  const saveItem = vi.fn();
  const close = vi.fn();

  async function render(existing?: MenuItem) {
    TestBed.configureTestingModule({
      providers: [
        { provide: MenuSalesApi, useValue: { addItem, saveItem } },
        { provide: MAT_DIALOG_DATA, useValue: { item: existing, menu } },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    const fixture = TestBed.createComponent(MenuItemDialog);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, page: fixture.componentInstance as unknown as Record<string, any> };
  }

  beforeEach(() => {
    addItem.mockReset();
    saveItem.mockReset();
    close.mockReset();
  });

  it('adds a new one in the first category, its sizes and add-ons as typed', async () => {
    const saved = item({ id: 6102, name: 'Pepperoni' });
    addItem.mockReturnValue(of(saved));
    const { page } = await render();

    expect(page['category']).toBe('Pizza');
    Object.assign(page, { name: ' Pepperoni ', nameAr: ' ', price: '150', sizes: [{ name: ' Large ', nameAr: '', price: '190' }], addOnIds: [3] });
    await page['save']();

    expect(addItem).toHaveBeenCalledWith({
      number: null, name: 'Pepperoni', nameAr: null, category: 'Pizza', price: 150, isPriceBasedOnAddons: false, isAvailable: true,
      sizes: [{ name: 'Large', nameAr: null, price: 190 }], addOnIds: [3],
      // Sold on both by default, its add-ons optional and any number of them.
      availableInPos: true, availableInDelivery: true, addOnsRequired: false, addOnsSingleChoice: false,
    });
    expect(close).toHaveBeenCalledWith(saved);
  });

  it('changes one by its code, and says why the API refused it', async () => {
    saveItem.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { detail: 'An item cannot have two sizes named Large.' } })));
    const { fixture, el, page } = await render(margherita);

    expect(page['sizes']).toEqual([{ name: 'Medium', nameAr: null, price: 160 }, { name: 'Large', nameAr: 'كبير', price: 180 }]);
    await page['save']();
    fixture.detectChanges();

    expect(saveItem.mock.lastCall![0]).toBe(6101);
    expect(close).not.toHaveBeenCalled();
    expect(text(el)).toContain('An item cannot have two sizes named Large.');
  });
});
