# بروكسي (Ifhamha Proxy)

بروكسي ويب مبني على [Scramjet](https://github.com/MercuryWorkshop/scramjet) + [Wisp](https://github.com/MercuryWorkshop/wisp-protocol)
مع واجهة عربية (كحلي/أصفر).

## التشغيل

```sh
npm install
npm start
```

السيرفر بيقدم:

- الواجهة العربية (خانة عنوان + تابات + صفحة رئيسية)
- ملفات Scramjet و controller من `node_modules`
- نقطة Wisp على `/wisp/` (WebSocket) — نفس السيرفر، نفس الأصل

بيحتاج HTTPS في الإنتاج (service worker) و WebSocket شغال على الاستضافة.
