import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import { PosAdminApi, PosDiscountRule, PosHrEmployeesResponse, PosUser, PosVisibilityCategory, posPermissionGroups, posRoleDefaults } from '../../core/costing/pos-admin';
import { NotifyService } from '../../core/ui/notify.service';
import { PosDiscountDialog, PosDiscountDialogData } from './pos-discount-dialog';
import { PosDiscountsPage } from './pos-discounts-page';
import { PosMenuVisibilityPage } from './pos-menu-visibility-page';
import { PosUserPasswordDialog, PosUserPinDialog } from './pos-user-credential-dialogs';
import { PosUserDialog, PosUserDialogData } from './pos-user-dialog';
import { PosUsersPage } from './pos-users-page';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

const menu: PosVisibilityCategory[] = [
  {
    id: 3, name: 'Pizza', nameAr: 'بيتزا', displayOrder: 1, showOnPos: true,
    items: [
      { code: 61, name: 'Margherita', nameAr: 'مارجريتا', price: 120, sizes: 0, pricedByAddOns: false, isCombo: false, isAvailable: true, showOnPos: true },
      { code: 62, name: 'Pepperoni', nameAr: null, price: 140, sizes: 2, pricedByAddOns: false, isCombo: false, isAvailable: true, showOnPos: false },
    ],
  },
  {
    id: 4, name: 'Drinks', nameAr: 'مشروبات', displayOrder: 2, showOnPos: false,
    items: [{ code: 71, name: 'Cola', nameAr: 'كولا', price: 20, sizes: 0, pricedByAddOns: false, isCombo: false, isAvailable: true, showOnPos: true }],
  },
];

function rule(overrides: Partial<PosDiscountRule>): PosDiscountRule {
  return {
    id: 'owner', code: 'OWNER', nameEn: 'Owner', nameAr: 'أونر', type: 'Percentage', value: 100, scope: 'EntireCheck', categoryIds: [], itemIds: [], targets: [],
    requiresManagerPin: true, vatOnOriginalPrice: false, isActive: true, sortOrder: 1, updatedAtUtc: '2026-12-01T10:00:00Z', updatedBy: 'Boss', ...overrides,
  };
}

function user(overrides: Partial<PosUser>): PosUser {
  return {
    id: 'omar', name: 'Omar', role: 'Manager', permissions: null, maxDiscountPercent: null, isActive: true, hasPin: true, pinSetAtUtc: '2026-12-01T10:00:00Z',
    updatedAtUtc: '2026-12-01T10:00:00Z', updatedBy: 'Boss', hrEmployeeId: null, employeeCode: null, department: null,
    email: null, hasPassword: false, passwordSetAtUtc: null, externalPosUserId: null, ...overrides,
  };
}

const hrList: PosHrEmployeesResponse = {
  source: 'Live',
  message: null,
  syncedAtUtc: '2026-12-05T10:00:00Z',
  employees: [
    { hrEmployeeId: 'hr-1', name: 'Mona Adel', code: 'EMP-17', department: 'Front of House', branch: 'Main', hasPosAccount: false, posUserName: null },
    { hrEmployeeId: 'hr-2', name: 'Sara Nabil', code: 'EMP-22', department: 'Cashier', branch: 'Main', hasPosAccount: true, posUserName: 'Sara' },
  ],
};

describe('POS in Costing (نقطة البيع)', () => {
  const api = {
    discounts: vi.fn(), saveDiscount: vi.fn(), deleteDiscount: vi.fn(), users: vi.fn(), hrEmployees: vi.fn(), permissionSchema: vi.fn(),
    createUserFromHr: vi.fn(), saveUser: vi.fn(), setUserPin: vi.fn(), setUserPassword: vi.fn(), menuVisibility: vi.fn(), showCategory: vi.fn(), showItem: vi.fn(),
  };
  const close = vi.fn();
  const notify = { info: vi.fn(), error: vi.fn() };
  const promo = rule({ id: 'promo', code: 'PROMO', nameEn: 'Promo', nameAr: 'عرض', value: 20, scope: 'Categories', categoryIds: [3], targets: ['Pizza'], requiresManagerPin: false, vatOnOriginalPrice: true, sortOrder: 2 });

  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.discounts.mockReturnValue(of([rule({}), promo]));
    api.menuVisibility.mockReturnValue(of(menu));
    api.users.mockReturnValue(of([
      user({}),
      user({
        id: 'sara', name: 'Sara', role: 'Cashier', permissions: ['service.terminal', 'action.discount'], maxDiscountPercent: 10,
        hrEmployeeId: 'hr-2', employeeCode: 'EMP-22', department: 'Cashier',
      }),
    ]));
    api.hrEmployees.mockReturnValue(of(hrList));
    api.permissionSchema.mockReturnValue(of({ groups: posPermissionGroups, roleDefaults: posRoleDefaults }));
    close.mockReset();
    notify.info.mockReset();
    notify.error.mockReset();
  });

  function providers(can: (p: string) => boolean = () => true, data?: unknown) {
    return [
      { provide: PosAdminApi, useValue: api },
      { provide: AuthService, useValue: { can } },
      { provide: NotifyService, useValue: notify },
      { provide: MatDialog, useValue: { open: vi.fn() } },
      { provide: MatDialogRef, useValue: { close } },
      ...(data ? [{ provide: MAT_DIALOG_DATA, useValue: data }] : []),
    ];
  }

  async function render<T>(component: Type<T>, can?: (p: string) => boolean, data?: unknown) {
    TestBed.configureTestingModule({ providers: providers(can, data) });
    const fixture = TestBed.createComponent(component);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, page: fixture.componentInstance as unknown as Record<string, any> };
  }

  it('lists the POS discounts with what each is on, and switches one off at a touch', async () => {
    api.saveDiscount.mockImplementation((id: string, input: object) => of({ ...promo, ...input, id }));
    const { el, page, fixture } = await render(PosDiscountsPage);
    expect([...el.querySelectorAll('table.discounts tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 5).map(text))).toEqual([
      ['OWNER', 'Ownerأونر', '100%', 'Entire check الشيك بالكامل', 'Manager PIN · رقم المدير'],
      ['PROMO', 'Promoعرض', '20%', 'Categories أقسامPizza', 'VAT on original · ضريبة على الأصل'],
    ]);
    await page['setActive'](promo, false);
    fixture.detectChanges();
    expect(api.saveDiscount).toHaveBeenCalledWith('promo', expect.objectContaining({ code: 'PROMO', isActive: false, categoryIds: [3], vatOnOriginalPrice: true }));
    expect(el.querySelectorAll('tr.off').length).toBe(1);

    // Read only, without the right to change the stock records.
    TestBed.resetTestingModule();
    const viewer = await render(PosDiscountsPage, (p) => p !== Permissions.InventoryManage);
    expect(viewer.el.querySelector('button.new')).toBeNull();
  });

  it('makes a discount on the categories chosen by touch, or on items found by a search, and says what is missing', async () => {
    api.saveDiscount.mockImplementation((id: string, input: object) => of({ ...rule({}), ...input, id }));
    const { el, page, fixture } = await render(PosDiscountDialog, undefined, { rule: null, menu, nextSortOrder: 3 } satisfies PosDiscountDialogData);
    page['code'].set('promo-20');
    page['nameEn'].set('Promo');
    page['nameAr'].set('عرض');
    page['value'].set(20);
    page['scope'].set('Categories');
    await page['save']();
    expect(page['problem']()).toBe('Choose the categories the discount is on. · اختر الأقسام.');
    fixture.detectChanges();
    [...el.querySelectorAll<HTMLButtonElement>('.picks.categories .chip')].find((b) => text(b).startsWith('Pizza'))!.click();
    page['vatOnOriginalPrice'].set(true);
    await page['save']();
    expect(api.saveDiscount).toHaveBeenCalledWith(expect.any(String), {
      code: 'promo-20', nameEn: 'Promo', nameAr: 'عرض', type: 'Percentage', value: 20, scope: 'Categories', categoryIds: [3], itemIds: [],
      requiresManagerPin: false, vatOnOriginalPrice: true, isActive: true, sortOrder: 3,
    });
    expect(close).toHaveBeenCalled();

    // On items: found by name or code, ticked; a percentage over 100 refused before anything is sent.
    TestBed.resetTestingModule();
    const items = await render(PosDiscountDialog, undefined, { rule: null, menu, nextSortOrder: 1 } satisfies PosDiscountDialogData);
    items.page['code'].set('COLA');
    items.page['nameEn'].set('Cola deal');
    items.page['scope'].set('Items');
    items.page['find'].set('kola');
    items.fixture.detectChanges();
    items.page['find'].set('cola');
    items.fixture.detectChanges();
    expect([...items.el.querySelectorAll('.item-list .item')].map((b) => text(b.querySelector('.name')!))).toEqual(['Colaكولا']);
    items.el.querySelector<HTMLButtonElement>('.item-list .item')!.click();
    items.page['value'].set(150);
    await items.page['save']();
    expect(items.page['problem']()).toContain('A percentage is more than 0 and 100 at most');
    items.page['type'].set('FixedAmount');
    items.page['value'].set(5);
    await items.page['save']();
    expect(api.saveDiscount.mock.lastCall![1]).toMatchObject({ type: 'FixedAmount', value: 5, scope: 'Items', itemIds: [71], categoryIds: [] });
  });

  it('lists the POS users with HR badges, protects the last active manager, and preserves HR metadata on toggle', async () => {
    api.saveUser.mockImplementation((id: string, input: object) => of({ ...user({}), ...input, id }));
    const { el, page } = await render(PosUsersPage);
    const rows = [...el.querySelectorAll('table.users tbody tr')];
    expect(rows.map((r) => [...r.querySelectorAll('td')].slice(0, 4).map(text))).toEqual([
      ['Omar', 'Manager مدير', 'Role defaults (24/24) · صلاحيات الدور', 'POS limit · حد نقطة البيع'],
      ['SaraHR · شؤون العاملينEMP-22 · Cashier', 'Cashier كاشير', '2/24 custom · صلاحية مخصصة', '10%'],
    ]);
    const toggles = [...el.querySelectorAll('mat-slide-toggle button[role="switch"]')] as HTMLButtonElement[];
    expect(toggles.map((t) => t.disabled)).toEqual([true, false]);

    await page['setActive'](page['users']()[1], false);
    expect(api.saveUser).toHaveBeenCalledWith('sara', expect.objectContaining({
      name: 'Sara', isActive: false, hrEmployeeId: 'hr-2', employeeCode: 'EMP-22', department: 'Cashier',
    }));

    // Row actions expose Permissions, PIN, Password, and Edit buttons directly.
    expect(el.querySelector('button[aria-label="Permissions Sara"]')).not.toBeNull();
    expect(el.querySelector('button[aria-label="PIN Sara"]')).not.toBeNull();
    expect(el.querySelector('button[aria-label="Password Sara"]')).not.toBeNull();
    expect(el.querySelector('button[aria-label="Edit Sara"]')).not.toBeNull();

    // Empty state instructs the user to click Sync (مزامنة) in OtantikPOS.
    TestBed.resetTestingModule();
    api.users.mockReturnValue(of([]));
    const empty = await render(PosUsersPage);
    expect(text(empty.el)).toContain('Sync (مزامنة)');
  });

  it('validates and saves PIN and Email/Password via dedicated row dialogs', async () => {
    const sara = user({ id: 'sara', name: 'Sara', role: 'Manager', email: 'sara@otantik.com', hasPassword: true });
    api.setUserPin.mockReturnValue(of(sara));
    api.setUserPassword.mockReturnValue(of(sara));

    const pinDlg = await render(PosUserPinDialog, undefined, sara);
    pinDlg.page['pin'].set('12');
    await pinDlg.page['save']();
    expect(pinDlg.page['problem']()).toContain('four digits');
    pinDlg.page['pin'].set('7391');
    await pinDlg.page['save']();
    expect(api.setUserPin).toHaveBeenCalledWith('sara', '7391');

    TestBed.resetTestingModule();
    const pwdDlg = await render(PosUserPasswordDialog, undefined, sara);
    pwdDlg.page['email'].set('invalid-email');
    await pwdDlg.page['save']();
    expect(pwdDlg.page['problem']()).toContain('email');
    pwdDlg.page['email'].set('boss@otantik.com');
    pwdDlg.page['password'].set('short');
    await pwdDlg.page['save']();
    expect(pwdDlg.page['problem']()).toContain('8 characters');
    pwdDlg.page['password'].set('NewStrongPass123');
    await pwdDlg.page['save']();
    expect(api.setUserPassword).toHaveBeenCalledWith('sara', 'boss@otantik.com', 'NewStrongPass123');
  });

  it('runs the 3-step HR wizard: disables already-linked HR rows, preselects role defaults, toggles section All, and saves', async () => {
    api.createUserFromHr.mockImplementation((input: object) => of(user({ id: 'new-1', name: 'Mona Adel', hrEmployeeId: 'hr-1', ...input })));
    const { el, page, fixture } = await render(PosUserDialog, undefined, { user: null, lastManager: false } satisfies PosUserDialogData);

    // Step 1: no free-text Name input, Next disabled until an eligible employee is picked, hasPosAccount disabled.
    expect(el.querySelector('input[aria-label="Name"]')).toBeNull();
    const cards = [...el.querySelectorAll<HTMLButtonElement>('.emp-card')];
    expect(cards.length).toBe(2);
    expect(cards[0].disabled).toBe(false);
    expect(cards[1].disabled).toBe(true);
    expect(text(cards[1])).toContain('Has account · لديه حساب');
    expect(el.querySelector<HTMLButtonElement>('button.next-btn')!.disabled).toBe(true);

    // Clicking Refresh triggers live refresh.
    el.querySelector<HTMLButtonElement>('button.refresh-btn')!.click();
    expect(api.hrEmployees).toHaveBeenCalledWith(true);

    // Select Mona Adel and move to Step 2.
    cards[0].click();
    fixture.detectChanges();
    expect(el.querySelector<HTMLButtonElement>('button.next-btn')!.disabled).toBe(false);
    el.querySelector<HTMLButtonElement>('button.next-btn')!.click();
    fixture.detectChanges();
    expect(page['step']()).toBe(2);

    // Default role is Cashier (13/24); switching to Captain preselects 5/24, Kitchen 1/24, back to Cashier 13/24.
    expect(page['grantedCount']()).toBe(13);
    page['setRole']('Captain');
    fixture.detectChanges();
    expect(page['grantedCount']()).toBe(5);
    page['setRole']('Kitchen');
    fixture.detectChanges();
    expect(page['grantedCount']()).toBe(1);
    page['setRole']('Cashier');
    fixture.detectChanges();
    expect(page['grantedCount']()).toBe(13);

    // Master "All · الكل" toggle on Setup section enables all 7 setup permissions and updates counts immediately.
    const setupGroup = posPermissionGroups.find((g) => g.key === 'setup')!;
    expect(page['enabledInGroup'](setupGroup)).toBe(0);
    page['setGroupAll'](setupGroup, true);
    fixture.detectChanges();
    expect(page['enabledInGroup'](setupGroup)).toBe(7);
    expect(page['grantedCount']()).toBe(20);

    // Advance to Step 3: validate 4-digit PIN, then save with HR employee id + custom permissions.
    el.querySelector<HTMLButtonElement>('button.next-btn')!.click();
    fixture.detectChanges();
    expect(page['step']()).toBe(3);

    await page['save']();
    expect(page['problem']()).toBe('A PIN is four digits. · الرقم السري 4 أرقام.');

    page['pin'].set('2468');
    page['maxDiscount'].set(15);
    await page['save']();
    expect(api.createUserFromHr).toHaveBeenCalledWith(expect.objectContaining({
      hrEmployeeId: 'hr-1',
      role: 'Cashier',
      maxDiscountPercent: 15,
      isActive: true,
      pin: '2468',
    }));
    const sentPerms = api.createUserFromHr.mock.lastCall![0].permissions as string[];
    expect(sentPerms.length).toBe(20);
    expect(sentPerms).toContain('setup.menu');
    expect(sentPerms).toContain('setup.integrations');
    expect(close).toHaveBeenCalled();
  });

  it('edits existing HR-linked and legacy POS users without losing HR link and protects the last active manager', async () => {
    api.saveUser.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { detail: 'Another member of staff has this PIN: choose another.' } })));
    const edit = await render(PosUserDialog, undefined, {
      user: user({ id: 'sara', name: 'Sara', role: 'Cashier', hrEmployeeId: 'hr-2', employeeCode: 'EMP-22', department: 'Cashier' }),
      lastManager: false,
    } satisfies PosUserDialogData);
    expect(edit.el.querySelector('input[aria-label="Name"]')).toBeNull();
    expect(text(edit.el)).toContain('HR · شؤون العاملين');
    await edit.page['save']();
    expect(api.saveUser.mock.lastCall![1]).toMatchObject({
      name: 'Sara', pin: null, permissions: null, hrEmployeeId: 'hr-2', employeeCode: 'EMP-22', department: 'Cashier',
    });
    expect(edit.page['problem']()).toContain('Another member of staff has this PIN');

    // Legacy user without hrEmployeeId keeps Name editable; last active manager shows lock notice.
    TestBed.resetTestingModule();
    const last = await render(PosUserDialog, undefined, { user: user({}), lastManager: true } satisfies PosUserDialogData);
    expect(last.el.querySelector('input[aria-label="Name"]')).not.toBeNull();
    expect(text(last.el)).toContain('The only active POS manager: make someone else a manager first.');
  });

  it('shows the menu with its codes, names and prices read only, and switches what the POS shows at a touch', async () => {
    api.showCategory.mockImplementation((id: number, show: boolean) => of({ ...menu.find((c) => c.id === id)!, showOnPos: show }));
    api.showItem.mockImplementation((code: number, show: boolean) => of({ ...menu[0].items.find((i) => i.code === code)!, showOnPos: show }));
    const { el, page, fixture } = await render(PosMenuVisibilityPage);
    expect(text(el.querySelector('.count')!)).toBe('1 of 3 items on the POS · صنف ظاهر');
    page['expandAll'](true);
    fixture.detectChanges();
    const pizzaRows = [...el.querySelectorAll('section.category')[0].querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 3).map(text));
    expect(pizzaRows).toEqual([['61', 'Margheritaمارجريتا', 'L.E 120.00'], ['62', 'Pepperoni2 sizes · أحجام', 'L.E 140.00']]);
    expect(el.querySelectorAll('section.category input, section.category [contenteditable]').length).toBe(0);
    expect(text(el.querySelectorAll('section.category')[1])).toContain('Hidden with its category · مخفي مع القسم');

    await page['showCategory'](menu[1], true);
    await page['showItem'](menu[0], menu[0].items[1], true);
    fixture.detectChanges();
    expect(api.showCategory).toHaveBeenCalledWith(4, true);
    expect(api.showItem).toHaveBeenCalledWith(62, true);
    expect(text(el.querySelector('.count')!)).toBe('3 of 3 items on the POS · صنف ظاهر');

    // Refused: put back as it was, and said.
    api.showItem.mockReturnValue(throwError(() => new Error('down')));
    await page['showItem'](menu[0], menu[0].items[0], false);
    fixture.detectChanges();
    expect(text(el.querySelector('.count')!)).toBe('3 of 3 items on the POS · صنف ظاهر');
    expect(notify.error).toHaveBeenCalled();

    // A search keeps what it finds, opened.
    page['search'].set('cola');
    fixture.detectChanges();
    expect([...el.querySelectorAll('section.category .cat-row .name')].map(text)).toEqual(['Drinksمشروبات']);
  });
});
