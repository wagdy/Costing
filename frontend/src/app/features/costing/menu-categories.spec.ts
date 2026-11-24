import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { Menu, MenuCategory, MenuCategoryUsage, MenuSalesApi } from '../../core/costing/menu-sales.api';
import { ManageCategoriesDialog, MenuCategoryDeleteDialog, MenuCategoryFormDialog } from './menu-categories';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

const grill: MenuCategory = { id: 1, name: 'Grill', nameAr: 'مشويات', displayOrder: 1, items: 2 };
const test: MenuCategory = { id: 2, name: 'Test', nameAr: 'تست', displayOrder: 2, items: 0 };
const combos: MenuCategory = { id: 9, name: 'Combos & offers', nameAr: null, displayOrder: 9, items: 1 };
const categories = [grill, test, combos];
const after: Menu = { categories: [test, combos], items: [], addOns: [] };

describe('a menu category', () => {
  const api = { addCategory: vi.fn(), saveCategory: vi.fn(), deleteCategory: vi.fn(), categoryUsage: vi.fn(), menuSummary: vi.fn() };
  const close = vi.fn();
  const open = vi.fn();

  function configure(data: unknown) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: MenuSalesApi, useValue: api },
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } },
        { provide: MatDialog, useValue: { open } },
      ],
    });
  }

  async function render<T>(component: Type<T>, data: unknown) {
    configure(data);
    const fixture = TestBed.createComponent(component);
    await fixture.whenStable();
    fixture.detectChanges();
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { el: fixture.nativeElement as HTMLElement, page: fixture.componentInstance as unknown as Record<string, any>, settle };
  }

  const usage = (u: Partial<MenuCategoryUsage>): MenuCategoryUsage => ({ id: 1, name: 'Grill', nameAr: null, items: 0, deletedItems: 0, recipes: 0, isSystem: false, ...u });

  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.addCategory.mockReturnValue(of(after));
    api.saveCategory.mockReturnValue(of(after));
    api.deleteCategory.mockReturnValue(of(after));
    api.menuSummary.mockReturnValue(of({ categories, items: [], addOns: [] }));
    close.mockReset();
    open.mockReset();
  });

  it('is added with its English and Arabic names and its order, after the last', async () => {
    const { page } = await render(MenuCategoryFormDialog, { nextOrder: 10 });
    expect(page['order']).toBe(10);
    Object.assign(page, { name: ' Desserts ', nameAr: ' حلويات ' });
    await page['save']();
    expect(api.addCategory).toHaveBeenCalledWith('Desserts', 'حلويات', 10);
    expect(close).toHaveBeenCalledWith(after);
  });

  it('is renamed in both languages and moved, and keeps the dialog open on a refusal', async () => {
    const { page } = await render(MenuCategoryFormDialog, { category: grill });
    expect([page['name'], page['nameAr'], page['order']]).toEqual(['Grill', 'مشويات', 1]);
    Object.assign(page, { name: 'Grills', nameAr: 'المشويات', order: '3' });
    await page['save']();
    expect(api.saveCategory).toHaveBeenCalledWith(1, 'Grills', 'المشويات', 3);

    api.saveCategory.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { detail: 'There is a category called Test already.' } })));
    close.mockReset();
    Object.assign(page, { name: 'Test' });
    await page['save']();
    expect(page['problem']()).toBe('There is a category called Test already.');
    expect(close).not.toHaveBeenCalled();

    Object.assign(page, { name: '  ' });
    await page['save']();
    expect(page['problem']()).toContain('Name the category');
  });

  it('is deleted at once when empty, after a yes', async () => {
    api.categoryUsage.mockReturnValue(of(usage({ id: 2, name: 'Test' })));
    const { el, page } = await render(MenuCategoryDeleteDialog, { category: test, categories });
    expect(text(el)).toContain('Test is empty: no items and no recipes.');
    expect(el.querySelector('mat-select')).toBeNull();
    await page['remove']();
    expect(api.deleteCategory).toHaveBeenCalledWith(2, null);
    expect(close).toHaveBeenCalledWith(after);
  });

  it('holding items and recipes, is deleted only into a category chosen, each counted first', async () => {
    api.categoryUsage.mockReturnValue(of(usage({ items: 2, deletedItems: 1, recipes: 3 })));
    const { el, page, settle } = await render(MenuCategoryDeleteDialog, { category: grill, categories });
    expect([...el.querySelectorAll('.counts li')].map(text)).toEqual(['2 items on the menu · صنف', '1 deleted item · محذوف', '3 recipes · وصفة']);
    const go = [...el.querySelectorAll<HTMLButtonElement>('mat-dialog-actions button')].at(-1)!;
    expect(text(go)).toBe('Move and delete · نقل ثم حذف');
    expect(go.disabled).toBe(true);
    // Never into itself, nor the combo offers' own.
    expect(page['targets']().map((c: MenuCategory) => c.name)).toEqual(['Test']);
    await page['remove']();
    expect(api.deleteCategory).not.toHaveBeenCalled();

    page['moveTo'].set(2);
    await settle();
    expect(go.disabled).toBe(false);
    await page['remove']();
    expect(api.deleteCategory).toHaveBeenCalledWith(1, 2);
  });

  it('is never the combo offers’ while it holds them', async () => {
    api.categoryUsage.mockReturnValue(of(usage({ id: 9, name: 'Combos & offers', items: 1, isSystem: true })));
    const { el, page } = await render(MenuCategoryDeleteDialog, { category: combos, categories });
    expect(text(el)).toContain('It holds the combo offers');
    expect(page['canDelete']()).toBe(false);
  });

  it('is managed from one list, the system category with no actions, each change kept for the page', async () => {
    const { el, page, settle } = await render(ManageCategoriesDialog, { from: 'recipes' });
    const rows = [...el.querySelectorAll('tbody tr')];
    expect(rows.map((r) => [...r.querySelectorAll('td')].slice(0, 4).map(text))).toEqual([
      ['1', 'Grill', 'مشويات', '2'], ['2', 'Test', 'تست', '0'], ['9', 'Combos & offersSystem · النظام', '—', '1'],
    ]);
    expect(rows.map((r) => r.querySelectorAll('button').length)).toEqual([2, 2, 0]);
    // From Recipes: where the kitchen's own sections are.
    expect(el.querySelector('a[href="/costing/recipes/categories"]')).not.toBeNull();

    open.mockReturnValue({ afterClosed: () => of(after) });
    (rows[0].querySelector('button[aria-label="Delete Grill"]') as HTMLButtonElement).click();
    await settle();
    expect(open).toHaveBeenLastCalledWith(MenuCategoryDeleteDialog, expect.objectContaining({ data: { category: grill, categories } }));
    expect([...el.querySelectorAll('tbody tr')]).toHaveLength(2);

    page['close']();
    expect(close).toHaveBeenCalledWith(true);
  });
});
