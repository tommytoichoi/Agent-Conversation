# Agent Conversation

App chat chạy trên máy của bạn. Mỗi project bạn từng mở bằng Claude Code là một phòng chat để hỏi tiến độ, bạn thêm agent nào vào phòng nào tuỳ ý, và có thể lập group cho các agent tranh luận một đề bài.

## Chạy

Cần Node 24 trở lên và Claude Code đã đăng nhập (lệnh `claude` chạy được trong terminal).

```sh
npm start
```

Mở http://127.0.0.1:4317. Không cần `npm install` để chạy; lệnh đó chỉ cần khi muốn `npm run typecheck`.

## Có gì

- **Bảng tiến độ**: mọi project trên một màn hình, đọc thẳng từ git và nhật ký Claude Code nên hiện ngay và không tốn lượt agent nào.
  - Mỗi project một dòng: tên, phiên Claude Code gần nhất, nhánh, còn bao nhiêu file chưa commit và commit chưa push, lần cuối hoạt động.
  - Bấm vào một project để mở chi tiết ngay tại chỗ: commit cuối, câu cuối bạn hỏi Claude Code ở đó và câu cuối Claude báo lại. Bấm vào câu để xem cả tin, bấm **Xem … file chưa commit** để xem danh sách file. **Thu gọn hết** để gập lại.
  - **Còn dang dở** lọc ra project còn file chưa commit hoặc commit chưa push. Chấm cam **Đang hoạt động** nghĩa là nhật ký Claude Code của project vừa được ghi trong 2 phút qua.
  - Bảng tự đọc lại mỗi phút khi đang mở. **Làm mới** để đọc lại ngay, **Mở phòng** để sang phòng chat của project.
- **Tổng Quản**: trả lời nhanh tình hình tất cả project.
- **Phòng project**: tự tạo từ `~/.claude/projects/`, mỗi project một phòng. Project không có model hay quyền riêng; nó chỉ có tên, ghi chú cho agent, và danh sách agent bạn đưa vào.
  - Agent **Tiến Độ** có sẵn trong mỗi phòng. Bấm **+ Thêm agent** để đưa agent khác vào, bấm vào thẻ một agent để bỏ nó ra hoặc đặt nó làm người trả lời chính.
  - Tin nhắn thường thì agent đứng đầu trả lời. `@tên` để hỏi một agent khác, `@all` để cả phòng trả lời, **Hỏi cả phòng** để mỗi agent nói một lượt về những gì đã trao đổi.
- **Trang Agents**: danh sách agent bên trái, chi tiết bên phải. Ở đó bạn bật tắt từng ô quyền, chọn model, đặt ngoại lệ theo project, sửa vai trò. Thay đổi được lưu ngay.
  - Agent có sẵn: Tiến Độ, Phản Biện, Soi Rủi Ro, Kiến Trúc Sư, Thực Dụng, Thư Ký. Tạo thêm bằng **+ Tạo agent**.
- **Group**: chọn agent và chọn project được bàn tới, rồi gửi đề bài. Mỗi agent nói lần lượt, đủ số vòng thì dừng và chờ bạn.
  - Agent xem được tiến độ và Tổng Quản nói trước, để các agent khác có dữ kiện mà bàn.
  - `@tên` để hỏi riêng một agent, `@all` để cả group trả lời một lượt.
  - **Thêm vòng** cho cả group nói tiếp, **Chốt** để Thư Ký tổng kết, **Dừng** để ngắt ngay.
  - Nhắn giữa chừng thì agent đang nói sẽ nói xong, rồi group chuyển sang tin mới của bạn.
- **Sáng và tối**: giao diện theo chế độ của máy, đổi tay ở chân thanh bên.

Agent chỉ nói khi bạn làm gì đó. Không có lượt nào tự phát sinh.

## Quyền

Mỗi agent có bốn ô quyền ở trang Agents. Agent mới tạo chỉ bật hai ô đầu.

| Ô | Agent làm được gì |
|---|---|
| Đọc file | Mở và đọc file trong project (`Read`) |
| Tìm trong code | Tìm file theo tên và tìm chữ trong code (`Grep`, `Glob`) |
| Xem tiến độ | Mỗi lượt nhận trạng thái git và phần cuối log các phiên Claude Code gần đây của project |
| Sửa và tạo file | Sửa và tạo file (`Edit`, `Write`). Bật ô này thì ô Đọc file cũng bật |

- Quyền áp dụng trên các project gắn với phòng: project của phòng đó, hoặc các project bạn chọn cho group. Nhắn riêng với một agent thì không có project nào, nên agent không đọc được gì. Tổng Quản không đụng tới file.
- **Ngoại lệ theo project**: ở trang Agents, mỗi agent có thể được đặt quyền khác đi cho từng project (ví dụ được sửa ở project A, không được đọc ở project B). Chấm cam đánh dấu ô khác mặc định.
- Group có nhiều project: agent chỉ được làm những gì nó được phép ở tất cả các project đó. Project nào agent không có quyền gì thì nằm ngoài tầm với của nó.
- Quyền sửa chỉ có hiệu lực khi bạn hỏi thẳng agent đó: `@tên`, hoặc tin nhắn thường trong phòng project mà nó là người trả lời chính. Khi cả phòng nói lần lượt và khi Chốt, không agent nào sửa file.
- Agent không ghi được ra ngoài thư mục project, và không ô nào cho chạy lệnh. Agent sửa code xong không tự chạy test hay build được.
- Tin nhắn có sửa file sẽ ghi dòng "ĐÃ SỬA: …" ở dưới. Xem lại thay đổi bằng `git diff` trong project.
- Agent đang sửa file không biết bạn có đang mở Claude Code trên cùng project hay không. Tránh để cả hai sửa cùng một file.

## Cách hoạt động

Mỗi lượt nói là một tiến trình `claude -p` mới, không lưu phiên, tắt hook, plugin, CLAUDE.md và MCP của bạn, và chỉ có các tool mà các ô quyền cho phép. Vì vậy:

- Mỗi lượt tính vào hạn mức Claude Code của bạn. Group 4 agent, 3 vòng là 12 lượt cho một tin nhắn.
- Mỗi lượt mất khoảng 20 giây, phần lớn là thời gian khởi động Claude Code.
- Agent không nhớ gì giữa các lượt ngoài lịch sử chat trong phòng.

## Model

Mỗi agent dùng model riêng của nó, hoặc model mặc định chung nếu không chọn. Cả hai đều đặt ở trang Agents: model mặc định chung ở đầu danh sách, model riêng ở phần chi tiết của từng agent. Project không có model.

| Lựa chọn | Hợp với | Giá so với Fable 5.2 |
|---|---|---|
| Haiku 5.5 | Hỏi tiến độ, tổng kết | khoảng 1/80 |
| Sonnet 5.5 | Tranh luận thường ngày | khoảng 1/4 |
| Opus 5.5 | Soi code, kiến trúc | khoảng 1/2 |
| Fable 5.2 | Việc khó nhất | 1 |

Giá tính theo bảng giá API, dùng để ước lượng model nào ăn hạn mức nhanh hơn. Chọn "Khác" để nhập tên model bất kỳ mà Claude Code nhận. Nếu không đặt gì, agent dùng model mặc định của Claude Code trên máy. Mỗi câu trả lời ghi model đã viết ra nó, cạnh giờ gửi. Danh sách lựa chọn nằm trong `server/models.ts`.

## Dữ liệu

Mọi thứ nằm trong `data/` (không đưa vào git): `config.json` giữ agent, quyền, ngoại lệ và ghi chú của project, `rooms.json` giữ danh sách phòng, `messages/` giữ tin nhắn từng phòng dạng JSONL.

Vì `data/` không vào git, máy khác clone repo về sẽ bắt đầu với lịch sử trống, các agent mặc định và danh sách project của chính máy đó. Muốn mang lịch sử theo thì trỏ `AGENT_CONV_DATA` tới một thư mục được đồng bộ. Lưu ý phòng của project gắn với đường dẫn project trên từng máy, nên chỉ khớp khi đường dẫn giống nhau.

Dữ liệu từ bản cũ (mỗi project là một agent, quyền là một mức duy nhất) được tự chuyển sang cấu trúc mới ở lần chạy đầu. Trước khi chuyển, toàn bộ được chép sang `data/backup-truoc-v2/`.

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
| `server/prompts.ts` | Lời dặn cho agent theo quyền của lượt đó, agent mặc định |
| `server/models.ts` | Danh sách model để chọn |
| `server/projects.ts` | Tìm project, đọc log phiên và git |
| `server/agents.ts` | Danh sách agent và project, quyền theo project, chuyển dữ liệu cũ |
| `server/store.ts` | Lưu cấu hình, phòng, tin nhắn |
| `web/` | Giao diện, không cần build. Font nằm trong `web/fonts/` nên app không gọi ra ngoài |
| `DESIGN.md` | Bảng màu, chữ, hình khối và quy ước của giao diện |
