import type { JagaState, OwnerLanguage, OwnerTranslations } from '../../../../shared/src/contracts.ts';
import { ACTION_COPY, OWNER_COPY, SAFETY_COPY } from '../../../../shared/src/copy.ts';

type Key = keyof typeof OWNER_COPY;
type Repair = keyof typeof ACTION_COPY;
type Field = OwnerTranslations | number;

const symptoms = {
  menu: { en: 'customers cannot open the menu', ms: 'pelanggan tidak dapat membuka menu', zh: '顾客无法打开菜单' },
  cart: { en: 'customers cannot add items to their cart', ms: 'pelanggan tidak dapat memasukkan barang ke dalam troli', zh: '顾客无法将商品放入购物车' },
  checkout: { en: 'customers cannot check out', ms: 'pelanggan tidak boleh membuat bayaran', zh: '顾客无法结账' },
  shop: { en: 'the shop is not working as expected', ms: 'kedai tidak berfungsi seperti biasa', zh: '商店无法正常运作' },
};

const causes: Record<Repair, OwnerTranslations> = {
  rollback_release: { en: 'the latest version of your shop is having trouble', ms: 'versi terkini kedai anda bermasalah', zh: '您的商店最新版本出现了问题' },
  restore_config: { en: 'the shop settings changed', ms: 'tetapan kedai telah berubah', zh: '商店设置发生了变化' },
  restart_service: { en: 'your shop stopped responding', ms: 'kedai anda tidak memberi respons', zh: '您的商店停止响应' },
  free_disk_space: { en: 'your shop is running out of space', ms: 'ruang simpanan kedai anda hampir penuh', zh: '您的商店存储空间不足' },
  set_flag: { en: 'the payment company is not answering', ms: 'syarikat pembayaran tidak memberi respons', zh: '支付公司没有响应' },
};

export function askFields(action: unknown) {
  if (typeof action !== 'string' || !Object.hasOwn(ACTION_COPY, action)) return;
  const repair = action as Repair;
  return { cause: causes[repair], action: ACTION_COPY[repair], safety: SAFETY_COPY[repair] };
}

export function detectedFields(journeys: Record<string, unknown[]>) {
  for (const name of ['menu', 'cart', 'checkout'] as const) {
    const sample = journeys[name].findLast((s): s is { env: string; ok: boolean } =>
      !!s && typeof s === 'object' && 'env' in s && s.env === 'prod');
    if (sample?.ok === false) return { what: symptoms[name] };
  }
  return { what: symptoms.shop };
}

export function formatOwnerMessage(key: Key, fields: Record<string, Field> = {}): OwnerTranslations {
  function render(language: OwnerLanguage) {
    return OWNER_COPY[key][language].replace(/\{(\w+)\}/g, (_, name: string) => {
      const field = fields[name];
      if (typeof field !== 'number') return field[language];
      return String(name === 'seconds' ? Math.max(1, Math.round(field)) : field);
    });
  }
  return { en: render('en'), ms: render('ms'), zh: render('zh') };
}

export function observedOutcome(key: 'back_to_normal' | 'escalate', audit: JagaState['audit']): OwnerTranslations | undefined {
  const undo = audit.findLast(entry => entry.type === 'undo');
  if (key === 'back_to_normal' && undo?.action === 'set_flag' && undo.actor === 'jaga'
    && undo.ok === true && undo.written === false) {
    return {
      en: 'Customers can pay by card again.',
      ms: 'Pelanggan boleh membayar dengan kad semula.',
      zh: '顾客可以再次刷卡付款了。',
    };
  }
  const action = audit.findLast(entry => entry.type === 'action');
  if (key === 'escalate' && undo?.action === 'rollback_release' && undo.ok === false
    && action?.action === 'rollback_release' && action.ok === true) {
    return {
      en: 'I changed your shop to a previous version and could not undo that change. Please contact a developer and show them this report.',
      ms: 'Saya menukar kedai anda kepada versi terdahulu dan tidak dapat membatalkan perubahan itu. Sila hubungi pembangun dan tunjukkan laporan ini.',
      zh: '我已将您的商店恢复到之前的版本，但无法撤销这次更改。请联系开发人员，并把这份报告交给他们。',
    };
  }
}
