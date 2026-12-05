export const OWNER_COPY = {
  detected: {
    en: "Your shop has a problem: {what}. I am looking into it now.",
    ms: "Kedai anda ada masalah: {what}. Saya sedang menyiasat sekarang.",
    zh: "您的商店出现问题：{what}。我正在处理。",
  },
  ask: {
    en: "I found the likely cause: {cause}. I want to {action}. {safety}",
    ms: "Saya jumpa punca yang mungkin: {cause}. Saya mahu {action}. {safety}",
    zh: "我找到了可能的原因：{cause}。我想{action}。{safety}",
  },
  fixed: {
    en: "Fixed in {seconds} seconds. {orders} orders failed during the problem.",
    ms: "Selesai dibaiki dalam {seconds} saat. {orders} pesanan gagal semasa masalah ini.",
    zh: "已在 {seconds} 秒内修复。问题期间有 {orders} 个订单失败。",
  },
  auto_fixed: {
    en: "Your shop had a problem I have seen before. I fixed it in {seconds} seconds. Nothing for you to do.",
    ms: "Kedai anda ada masalah yang saya pernah lihat. Saya sudah baiki dalam {seconds} saat. Anda tidak perlu buat apa-apa.",
    zh: "您的商店出现了我以前见过的问题。我已在 {seconds} 秒内修复，您无需做任何事。",
  },
  not_ours: {
    en: "The payment company is not answering. Your shop is fine. I switched on \"pay at pickup\" so customers can still order.",
    ms: "Syarikat pembayaran tidak memberi respons. Kedai anda tiada masalah. Saya hidupkan \"bayar semasa ambil\" supaya pelanggan masih boleh membuat pesanan.",
    zh: "支付公司没有响应。您的商店本身没有问题。我已开启“到店付款”，顾客仍然可以下单。",
  },
  back_to_normal: {
    en: "The payment company is working again. I switched card payment back on.",
    ms: "Syarikat pembayaran sudah berfungsi semula. Saya hidupkan semula pembayaran kad.",
    zh: "支付公司已恢复正常。我已重新开启刷卡付款。",
  },
  escalate: {
    en: "I could not find a safe fix. I have not changed anything. Please contact a developer and show them this report.",
    ms: "Saya tidak jumpa cara baiki yang selamat. Saya tidak mengubah apa-apa. Sila hubungi pembangun dan tunjukkan laporan ini.",
    zh: "我没有找到安全的修复方法，也没有做任何更改。请联系开发人员并出示这份报告。",
  },
  reminder: {
    en: "I am still waiting for your answer. Your shop is still affected.",
    ms: "Saya masih menunggu jawapan anda. Kedai anda masih terjejas.",
    zh: "我仍在等待您的答复。您的商店仍受影响。",
  },
  promoted: {
    en: "I have now fixed this kind of problem {n} times. Next time I will fix it at once and tell you after.",
    ms: "Saya sudah baiki masalah jenis ini {n} kali. Lain kali saya akan terus baiki dan maklumkan anda selepas itu.",
    zh: "这类问题我已成功修复 {n} 次。下次我会直接修复，然后再通知您。",
  },
} as const;

export const ACTION_COPY = {
  rollback_release: {
    en: "go back to the last version of your shop that worked",
    ms: "kembali kepada versi kedai anda yang terakhir berfungsi",
    zh: "恢复到上一个正常运行的商店版本",
  },
  restore_config: {
    en: "put back the last settings that worked",
    ms: "mengembalikan tetapan terakhir yang berfungsi",
    zh: "恢复上一次正常使用的设置",
  },
  restart_service: {
    en: "restart your shop",
    ms: "memulakan semula kedai anda",
    zh: "重新启动您的商店",
  },
  free_disk_space: {
    en: "clear temporary files to free up space",
    ms: "memadam fail sementara untuk mengosongkan ruang",
    zh: "清理临时文件以释放空间",
  },
  set_flag: {
    en: "switch on \"pay at pickup\" so customers can still order",
    ms: "menghidupkan \"bayar semasa ambil\" supaya pelanggan masih boleh membuat pesanan",
    zh: "开启“到店付款”，让顾客仍然可以下单",
  },
} as const;

const reversible = {
  en: "This can be undone.",
  ms: "Tindakan ini boleh dibatalkan.",
  zh: "此操作可以撤销。",
} as const;

export const SAFETY_COPY = {
  rollback_release: reversible,
  restore_config: reversible,
  restart_service: {
    en: "Your shop will be back in a few seconds. Nothing is lost.",
    ms: "Kedai anda akan kembali dalam beberapa saat. Tiada apa yang hilang.",
    zh: "您的商店几秒钟后就会恢复，不会丢失任何内容。",
  },
  free_disk_space: {
    en: "Only temporary files are removed. Your orders are not touched.",
    ms: "Hanya fail sementara dibuang. Pesanan anda tidak disentuh.",
    zh: "只会删除临时文件，不会影响您的订单。",
  },
  set_flag: reversible,
} as const;

export const BUTTON_COPY = {
  approve: {
    en: "Approve",
    ms: "Luluskan",
    zh: "批准",
  },
  deny: {
    en: "No",
    ms: "Tidak",
    zh: "不同意",
  },
  undo: {
    en: "Undo",
    ms: "Batalkan",
    zh: "撤销",
  },
} as const;

export const OWNER_ERROR_COPY = {
  language: {
    en: "Could not change the language.",
    ms: "Bahasa tidak dapat ditukar.",
    zh: "无法切换语言。",
  },
  decision: {
    en: "Could not send your answer. Try again.",
    ms: "Jawapan anda tidak dapat dihantar. Cuba lagi.",
    zh: "无法发送您的答复。请重试。",
  },
} as const;
