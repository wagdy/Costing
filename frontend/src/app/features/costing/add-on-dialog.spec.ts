import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { CostingApi, RecipeCostCard } from '../../core/costing/costing.api';
import { Menu, MenuAddOn, MenuItem, MenuSalesApi } from '../../core/costing/menu-sales.api';
import { AddOnDialog } from './add-on-dialog';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

function card(overrides: Partial<RecipeCostCard>): RecipeCostCard {
  return {
    targetKind: null, catalogItemId: null, variantId: null, itemCode: '', recipe: 'Recipe', recipeAr: null, category: null, hasRecipe: true, portions: 1,
    menuPrice: null, foodCostTargetPercent: 30, lines: [], costPerRecipe: 0, ingredientCostPerPortion: 0, sharedCostPerPortion: 0, costPerPortion: 0,
    marginPerPortion: null, foodCostPercentActual: null, idealSellingPrice: 0, missingPrices: [], status: 'WithinTarget', recipeId: 'r', recipeName: null,
    linkedTo: null, isStandalone: false, plannedPrice: null, usesBaseRecipe: false, isDeleted: false, deletedAtUtc: null, deletedBy: null,
    recipeCategoryId: null, recipeCategory: null, recipeCategoryAr: null, ...overrides,
  } as RecipeCostCard;
}

// Off the menu: extra cheese (12.50 a portion) and garlic sauce; the fries are A5's; the burger's sells its dish.
const cheese = card({ recipeId: 'cheese', recipe: 'Extra cheese', recipeName: 'Extra cheese', isStandalone: true, costPerPortion: 12.5 });
const sauce = card({ recipeId: 'sauce', recipe: 'Garlic sauce', recipeName: 'Garlic sauce', isStandalone: true, costPerPortion: 2 });
const fries = card({
  recipeId: 'fries', recipe: 'Fries', recipeName: 'Fries', recipeAr: 'بطاطس', targetKind: 'AddOn', catalogItemId: 5, itemCode: 'A5', linkedTo: 'Fries', costPerPortion: 8,
});
const burger = card({ recipeId: 'burger', recipe: 'Burger', targetKind: 'MenuItem', catalogItemId: 1, itemCode: '1', costPerPortion: 40 });

function item(id: number, name: string, category: string, extra: Partial<MenuItem> = {}): MenuItem {
  return { id, name, nameAr: null, category, price: 100, isPriceBasedOnAddons: false, isAvailable: true, isDeleted: false, sizes: [], addOnIds: [], ...extra };
}
const menu: Menu = {
  categories: [
    { id: 1, name: 'Grill', nameAr: 'مشويات', displayOrder: 1, items: 2 },
    { id: 2, name: 'Sandwiches', nameAr: null, displayOrder: 2, items: 2 },
    { id: 3, name: 'Combos & offers', nameAr: null, displayOrder: 3, items: 1 },
  ],
  items: [
    item(301, 'Kofta plate', 'Grill'),
    item(302, 'Kebab plate', 'Grill'),
    item(401, 'Kofta sandwich', 'Sandwiches'),
    item(402, 'Liver sandwich', 'Sandwiches'),
    item(403, 'Old sandwich', 'Sandwiches', { isDeleted: true }),
    item(9001, 'Duo', 'Combos & offers', { comboOfferId: 'duo' }),
  ],
  addOns: [],
};

describe('an add-on made from its recipe', () => {
  const writeAddOn = vi.fn();
  const close = vi.fn();
  const recipes = vi.fn();

  async function render(addOn?: MenuAddOn) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: CostingApi, useValue: { recipes } },
        { provide: MenuSalesApi, useValue: { menu: () => of(menu), writeAddOn } },
        { provide: MAT_DIALOG_DATA, useValue: { addOn } },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    const fixture = TestBed.createComponent(AddOnDialog);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const page = fixture.componentInstance as unknown as Record<string, any>;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const recipeRows = () => [...el.querySelectorAll<HTMLButtonElement>('.recipes .recipe')];
    const tiles = () => [...el.querySelectorAll('.preview .tile strong')].map(text);
    return { el, page, settle, recipeRows, tiles };
  }

  beforeEach(() => {
    writeAddOn.mockReset().mockImplementation((id: number | null, input: { name: string }) => of({ id: id ?? 12, ...input, isDeleted: false }));
    close.mockReset();
    recipes.mockReset().mockReturnValue(of([burger, cheese, sauce, fries]));
  });

  it('lists the recipes off the menu to choose from, another add-on’s shown but not taken, and no dish’s', async () => {
    const { recipeRows } = await render();
    expect(recipeRows().map((r) => [text(r.querySelector('strong')!), r.disabled])).toEqual([
      ['Extra cheese', false], ['Garlic sauce', false], ['Fries', true],
    ]);
    expect(text(recipeRows()[0])).toContain('Off the menu · مستقلة');
    expect(text(recipeRows()[0])).toContain('L.E 12.50');
    expect(text(recipeRows()[2])).toContain('On A5 · Fries');
  });

  it('fills its names from the recipe chosen, and shows its cost, profit and food cost as the price is typed', async () => {
    const { el, page, settle, recipeRows, tiles } = await render();
    expect(tiles()).toEqual(['—', '—', '—']);

    recipeRows()[0].click();
    await settle();
    expect(page['name']()).toBe('Extra cheese');
    page['price'].set(25);
    await settle();
    expect(tiles()).toEqual(['L.E 12.50', 'L.E 12.50', '50.0%']);
    // Above the 30% target: flagged.
    expect(el.querySelector('.tile.over')).not.toBeNull();

    // Another recipe: the name filled in from the first follows; one typed over stays.
    recipeRows()[1].click();
    await settle();
    expect(page['name']()).toBe('Garlic sauce');
    page['name'].set('House garlic');
    recipeRows()[0].click();
    await settle();
    expect(page['name']()).toBe('House garlic');
    expect(text(el.querySelector('input[name="code"]')!.closest('mat-form-field')!)).toContain('Given when saved');
  });

  it('saves it with its recipe, its channels and the categories and items it is sold on', async () => {
    const { el, page, settle, recipeRows } = await render();
    recipeRows()[0].click();
    page['nameAr'].set(' جبنة إضافية ');
    page['price'].set(25);
    await settle();

    // Grill as a whole; a single sandwich; never a deleted item or a combo.
    [...el.querySelectorAll<HTMLButtonElement>('.pills .pill')].find((b) => text(b).startsWith('Grill'))!.click();
    await settle();
    expect([...el.querySelectorAll('.pills .pill')].map((b) => text(b))).toEqual(['Grill 2', 'Sandwiches 2']);
    expect([...el.querySelectorAll('.items mat-checkbox')].map((c) => text(c))).toEqual(['401 Kofta sandwich · Sandwiches', '402 Liver sandwich · Sandwiches']);
    page['toggleItem'](401);
    page['inDelivery'].set(false);
    await settle();
    expect(text(el.querySelector('.scope p[role=status]')!)).toContain('On 3 items');

    await page['save']();
    expect(writeAddOn).toHaveBeenCalledWith(null, {
      name: 'Extra cheese', nameAr: 'جبنة إضافية', price: 25, isAvailable: true, availableInPos: true, availableInDelivery: false,
      recipe: { recipeId: 'cheese' }, soldOn: { allItems: false, categoryIds: [1], itemIds: [401] },
    });
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ id: 12, name: 'Extra cheese' }));
  });

  it('asks for a recipe before a new one is saved, and says why the API refused one', async () => {
    const { page, recipeRows, settle } = await render();
    page['name'].set('Mystery');
    await page['save']();
    expect(writeAddOn).not.toHaveBeenCalled();
    expect(page['problem']()).toContain('Choose the recipe it sells by');

    writeAddOn.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { detail: 'There is an add-on called Mystery already.' } })));
    recipeRows()[1].click();
    await settle();
    await page['save']();
    expect(page['problem']()).toBe('There is an add-on called Mystery already.');
    expect(close).not.toHaveBeenCalled();
  });

  it('opens an add-on on its own recipe, its names, its code and where it is sold, every item at once', async () => {
    const own = { id: 5, name: 'Fries', nameAr: 'بطاطس', price: 20, isDeleted: false, availableInPos: false,
      soldOn: { allItems: true, categoryIds: [], categories: [], itemIds: [], items: 4 } } as MenuAddOn;
    const { el, page, recipeRows, tiles } = await render(own);
    expect(page['recipeId']()).toBe('fries');
    expect(recipeRows().find((r) => r.classList.contains('on'))!.disabled).toBe(false);
    expect(text(recipeRows()[0])).toContain("This add-on's");
    expect((el.querySelector('input[name="code"]') as HTMLInputElement).value).toBe('A5');
    expect(tiles()).toEqual(['L.E 8.00', 'L.E 12.00', '40.0%']);
    expect(el.querySelector('.pills')).toBeNull();
    expect(text(el.querySelector('.scope p[role=status]')!)).toContain('On 4 items');

    await page['save']();
    expect(writeAddOn).toHaveBeenCalledWith(5, expect.objectContaining({
      name: 'Fries', nameAr: 'بطاطس', availableInPos: false, recipe: { recipeId: 'fries' }, soldOn: { allItems: true, categoryIds: [], itemIds: [] },
    }));
  });
});
