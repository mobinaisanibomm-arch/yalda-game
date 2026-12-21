# سرور بازی جایزه‌دار یلدا

## اجرا
    cd server && npm install && npm start

## متغیرهای محیطی
- `ADMIN_KEY`: رمز دیدن شماره کامل برندگان (حتماً بگذارید)
- `ALLOWED_ORIGIN`: آدرس سایت شما، مثلاً https://your-site.com
- `DB_PATH`: مسیر فایل دیتابیس. روی Render باید یک Disk پایدار وصل کنید و این مسیر را داخل آن بگذارید، وگرنه با هر ری‌استارت امتیازها پاک می‌شود.

## گرفتن برندگان
    curl -H "x-admin-key: <ADMIN_KEY>" https://<server>/admin/winners

## وصل کردن به سایت
در `script.js` مقدار `API_BASE` را روی آدرس این سرور بگذارید.
