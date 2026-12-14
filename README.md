# Agent Conversation

App chat chạy trên máy của bạn. Mỗi project bạn từng mở bằng Claude Code có một agent đại diện để hỏi tiến độ, và bạn có thể lập group cho các agent tranh luận một đề bài.

## Chạy

Cần Node 24 trở lên và Claude Code đã đăng nhập (lệnh `claude` chạy được trong terminal).

```sh
npm start
```

Mở http://127.0.0.1:4317. Không cần `npm install` để chạy; lệnh đó chỉ cần khi muốn `npm run typecheck`.

## Có gì

- **Tổng Quản**: trả lời nhanh tình hình tất cả project.
- **Agent project**: tự tạo từ `~/.claude/projects/`. Mỗi lượt, agent nhận trạng thái git và phần cuối log các phiên Claude Code gần đây của project, và được đọc file trong project.
- **Agent vai trò**: Phản Biện, Soi Rủi Ro, Kiến Trúc Sư, Thực Dụng, Thư Ký. Sửa hoặc tạo thêm trong giao diện.
- **Group**: thêm agent vào, gửi đề bài. Mỗi agent nói lần lượt, đủ số vòng thì dừng và chờ bạn.
  - Muốn bàn về một project thì thêm agent của project đó vào group: agent vai trò chỉ thấy code của những project có agent trong cùng group. Agent project và Tổng Quản luôn nói trước.
  - `@tên` để hỏi riêng một agent, `@all` để cả group trả lời một lượt.
  - **Thêm vòng** cho cả group nói tiếp, **Chốt** để Thư Ký tổng kết, **Dừng** để ngắt ngay.
  - Nhắn giữa chừng thì agent đang nói sẽ nói xong, rồi group chuyển sang tin mới của bạn.

Agent chỉ nói khi bạn làm gì đó. Không có lượt nào tự phát sinh.

## Quyền với file

Mỗi agent project và agent vai trò có một mức quyền, đặt trong phần sửa agent (nút ⚙, ô "Quyền với file"):

| Mức | Agent làm được gì |
|---|---|
| Không | Chỉ dựa vào snapshot và lịch sử chat |
| Chỉ đọc (mặc định) | Đọc và tìm trong code (`Read`, `Grep`, `Glob`) |
| Đọc và sửa | Thêm sửa và tạo file (`Edit`, `Write`) |

- Agent project có quyền trên project của nó. Agent vai trò có quyền trên các project có agent trong cùng group; nhắn riêng với agent vai trò thì không có project nào. Tổng Quản không đụng tới file.
- Quyền sửa chỉ có hiệu lực khi bạn gọi đích danh agent đó (`@tên` trong group, hoặc nhắn riêng). Trong vòng tranh luận chung và khi Chốt, mọi agent chỉ đọc.
- Agent không ghi được ra ngoài thư mục project, và không mức nào chạy được lệnh. Agent sửa code xong không tự chạy test hay build được.
- Tin nhắn có sửa file sẽ ghi dòng "Đã sửa: …" ở dưới. Xem lại thay đổi bằng `git diff` trong project.
- Agent đang sửa file không biết bạn có đang mở Claude Code trên cùng project hay không. Tránh để cả hai sửa cùng một file.

## Cách hoạt động

Mỗi lượt nói là một tiến trình `claude -p` mới, không lưu phiên, tắt hook, plugin, CLAUDE.md và MCP của bạn, và chỉ có các tool mà mức quyền cho phép. Vì vậy:

- Mỗi lượt tính vào hạn mức Claude Code của bạn. Group 4 agent, 3 vòng là 12 lượt cho một tin nhắn.
- Mỗi lượt mất khoảng 20 giây, phần lớn là thời gian khởi động Claude Code.
- Agent không nhớ gì giữa các lượt ngoài lịch sử chat trong phòng.

## Model

Mỗi agent dùng model riêng của nó, hoặc model mặc định chung nếu không chọn. Bấm **Model** ở cuối thanh bên để đặt mặc định chung và model của mọi agent trong một bảng; ô Model trong phần sửa agent cũng làm được cho từng agent.

| Lựa chọn | Hợp với | Giá so với Fable 5.2 |
|---|---|---|
| Haiku 5.5 | Hỏi tiến độ, tổng kết | khoảng 1/80 |
| Sonnet 5.5 | Tranh luận thường ngày | khoảng 1/4 |
| Opus 5.5 | Soi code, kiến trúc | khoảng 1/2 |
| Fable 5.2 | Việc khó nhất | 1 |

Giá tính theo bảng giá API, dùng để ước lượng model nào ăn hạn mức nhanh hơn. Chọn "Khác" để nhập tên model bất kỳ mà Claude Code nhận. Nếu không đặt gì, agent dùng model mặc định của Claude Code trên máy. Mỗi câu trả lời ghi model đã viết ra nó, cạnh giờ gửi. Danh sách lựa chọn nằm trong `server/models.ts`.

## Dữ liệu

Mọi thứ nằm trong `data/` (không đưa vào git): `config.json` giữ agent vai trò, mức quyền và các chỉnh sửa, `rooms.json` giữ danh sách phòng, `messages/` giữ tin nhắn từng phòng dạng JSONL.

Vì `data/` không vào git, máy khác clone repo về sẽ bắt đầu với lịch sử trống, 5 vai trò mặc định và danh sách project của chính máy đó. Muốn mang lịch sử theo thì trỏ `AGENT_CONV_DATA` tới một thư mục được đồng bộ. Lưu ý phòng nhắn riêng với agent project gắn với đường dẫn project trên từng máy, nên chỉ khớp khi đường dẫn giống nhau.

Server chỉ nghe trên `127.0.0.1` và từ chối yêu cầu từ trang web khác.

## Cấu hình

| Biến môi trường | Ý nghĩa | Mặc định |
|---|---|---|
| `PORT` | Cổng của server | `4317` |
| `CLAUDE_BIN` | Đường dẫn tới file chạy `claude` | tự tìm trên PATH |
| `CLAUDE_PROJECTS_DIR` | Nơi Claude Code lưu log phiên | `~/.claude/projects` |
| `AGENT_CONV_DATA` | Thư mục dữ liệu | `./data` |
| `AGENT_CONV_TURN_TIMEOUT_MS` | Thời gian tối đa cho một lượt | `300000` |

## Mã nguồn

| File | Việc |
|---|---|
| `server/index.ts` | HTTP API, luồng sự kiện, file tĩnh |
| `server/runs.ts` | Ai nói, mấy vòng, dừng, chen ngang |
| `server/claude.ts` | Chạy một lượt bằng Claude Code headless |
| `server/prompts.ts` | Lời dặn cho từng loại agent, vai trò mặc định |
| `server/models.ts` | Danh sách model để chọn |
| `server/projects.ts` | Tìm project, đọc log phiên và git |
| `server/agents.ts` | Danh sách agent |
| `server/store.ts` | Lưu cấu hình, phòng, tin nhắn |
| `web/` | Giao diện chat, không cần build |
