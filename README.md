# 100 Đồng — Đấu Trí Đặt Cược

Game đấu trí đặt cược kín dành cho **3–5 người chơi** (mỗi người khởi đầu `100` xu, chạm `9` điểm để thắng).

## Tính năng
- **🤖 Chơi với Bot (AI-Brain v2):** 5 tính cách (`Light Yagami`, `Sherlock`, `Joker`, `Conan`, `Deadpool`) biết đọc bàn, giữ xu và né va chạm `-1`.
- **👥 Chơi chung máy (Pass & Play):** Có màn hình che lượt để cược kín không lộ số xu.
- **🌐 Chơi Online Realtime (WebSocket chống F12):** Toàn bộ mức cược kín giữ trên server Node.js (`server.js`), chỉ lật cùng lúc khi tất cả đã chốt; hỗ trợ thêm Bot vào phòng chờ, copy link mời (`?room=CODE`), và tự nối lại nếu lỡ F5.

---

## Deploy nhanh

### 1. Render (Khuyên dùng — 1 click chạy cả Web + Phòng Online WebSocket)
👉 **[Deploy lên Render](https://render.com/deploy?repo=https://github.com/Kaori-damens/bet100-game)**

Render tự đọc file `render.yaml`, chạy `npm install && npm start` và cấp sẵn HTTPS + WSS (`wss://<ten-app>.onrender.com/ws`).

### 2. Vercel (Frontend tĩnh siêu nhanh)
👉 **[Deploy lên Vercel](https://vercel.com/new/clone?repository-url=https://github.com/Kaori-damens/bet100-game)**

- Chế độ **Chơi với Bot** và **Chung máy** chạy ngay lập tức trên Vercel.
- Để chơi **Online Realtime** trên bản Vercel: deploy thêm server lên Render, sau đó ở tab **Chơi Online** bấm mở **⚙️ Cài đặt Server WebSocket** và dán `wss://<ten-app>.onrender.com/ws` (link mời tạo ra sẽ tự gắn sẵn `?room=...&server=...` cho bạn bè).

---

## Chạy trên máy (Local)
```bash
npm install
npm start
```
Mở trình duyệt tại `http://localhost:3000`.
