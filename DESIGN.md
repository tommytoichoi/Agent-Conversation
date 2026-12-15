---
version: alpha
name: Agent Conversation
description: Phòng chat ấm, có các phần điều khiển kiểu bảng công tắc. Hai chế độ sáng và tối.
colors:
  light:
    bg: "#fbf3e8"
    side: "#f5eadb"
    surface: "#ffffff"
    surface-2: "#fff1b8"
    line: "#e8dac8"
    line-strong: "#241c15"
    ink: "#241c15"
    ink-2: "#675f57"
    ink-3: "#8a8076"
    accent: "#ffdd1f"
    on-accent: "#241c15"
    "on": "#e96a26"
    warn: "#b9440e"
  dark:
    bg: "#1b1713"
    side: "#15110e"
    surface: "#27211b"
    surface-2: "#3d3413"
    line: "#3b332a"
    line-strong: "#efe6da"
    ink: "#f4ece1"
    ink-2: "#bbb0a3"
    ink-3: "#8f8579"
    accent: "#ffd83a"
    on-accent: "#241c15"
    "on": "#f28b4e"
    warn: "#f5a06c"
typography:
  headline-lg:
    fontFamily: Be Vietnam Pro
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: -0.02em
  headline-md:
    fontFamily: Be Vietnam Pro
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: -0.01em
  body-md:
    fontFamily: Be Vietnam Pro
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.55
  body-sm:
    fontFamily: Be Vietnam Pro
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  label-md:
    fontFamily: IBM Plex Mono
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0.08em
rounded:
  sm: 8px
  md: 14px
  lg: 20px
  full: 999px
spacing:
  gap: 14px
  pad: 20px
  section: 30px
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 140ms
    delay: 0ms
    timingFunction: ease-out
components:
  button:
    textColor: "{colors.light.ink}"
    rounded: "{rounded.full}"
    padding: 5px 16px
  button-primary:
    backgroundColor: "{colors.light.accent}"
    textColor: "{colors.light.on-accent}"
    rounded: "{rounded.full}"
  row-selected:
    backgroundColor: "{colors.light.accent}"
    textColor: "{colors.light.on-accent}"
    rounded: "{rounded.md}"
  bubble:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.md}"
    padding: 10px 14px
  bubble-mine:
    backgroundColor: "{colors.light.accent}"
    textColor: "{colors.light.on-accent}"
    rounded: "{rounded.md}"
  permission-tile:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.md}"
    padding: 12px 14px
  switch:
    backgroundColor: "{colors.light.bg}"
    rounded: 7px
    width: 46px
    height: 26px
---

# Agent Conversation

## Overview

App chạy trên máy của một người, để người đó hỏi han các project qua chat và cho các agent tranh luận. Giao diện gộp hai giọng:

- **Phòng chat ấm** cho phần trò chuyện: nền kem, bong bóng tin nhắn, avatar tròn, nút bo tròn.
- **Bảng điều khiển** cho phần cài đặt: công tắc thật có chữ BẬT/TẮT, nhãn mục bằng chữ mono in hoa, viền mực đậm quanh thứ bấm được.

Ba màu, mỗi màu một việc, không dùng lẫn:

- **Vàng** (`accent`) là thứ đang được chọn: dòng đang mở ở thanh bên, model đang dùng, tin nhắn của chính bạn, nút chính.
- **Cam** (`on`) là thứ đang bật hoặc đang chạy: núm công tắc, chấm "đang trả lời", dấu khác mặc định, cảnh báo "sửa file".
- **Mực** (`line-strong`) viền quanh thứ bấm được hoặc đang bật.

Tham chiếu gốc là bản xem thử ở `@.design/agent-workspace/directions.html` (hướng D).

## Colors

Chế độ sáng là nền kem ấm, chữ nâu đen. Chế độ tối giữ nguyên sắc ấm (nâu đen, không phải xám xanh) và làm vàng, cam dịu đi một chút để không chói. Chữ trên nền vàng luôn là mực đậm `on-accent` ở cả hai chế độ.

Chế độ theo máy (`prefers-color-scheme`) là mặc định; người dùng ép sáng hoặc tối bằng công tắc ở chân thanh bên, lưu trong `localStorage`.

Avatar agent lấy màu riêng của từng agent, chữ trắng. Đó là chỗ duy nhất có màu ngoài bảng trên.

## Typography

- **Be Vietnam Pro** cho mọi chữ đọc: đủ dấu tiếng Việt ở mọi độ đậm. Tiêu đề dùng 700, tên dùng 500 hoặc 600, thân bài 400.
- **IBM Plex Mono** cho nhãn mục (in hoa, giãn chữ 0.08em), giờ giấc, tên model, đường dẫn, và chữ BẬT/TẮT. Mono báo hiệu "đây là dữ kiện của máy", không dùng cho câu văn.

Font nằm trong `web/fonts/` và do chính app phục vụ, nên app không gọi ra ngoài khi chạy.

## Layout

Ba cột khi ở trang Agents (thanh bên 288px, danh sách 328px, chi tiết co giãn tối đa 780px), hai cột khi ở phòng chat (thanh bên, phòng). Tin nhắn nằm trong cột rộng tối đa 900px, căn giữa. Khoảng cách giữa các mục trong trang chi tiết là 30px; trong một mục là 14px.

Dưới 1080px thanh bên và danh sách hẹp lại, các nút phụ ẩn đi. Dưới 760px các cột xếp chồng.

## Elevation & Depth

Một kiểu bóng duy nhất, rất nhẹ, cho thứ nổi trên nền: bong bóng tin nhắn, ô quyền, thẻ agent trong phòng, khung soạn tin. Thứ gì cần nổi bật hơn thì dùng viền mực 2px chứ không tăng bóng.

## Shapes

- Agent là **hình tròn** (avatar). Project và group là **hình vuông bo góc có viền** (`.pico`), để nhìn là biết đâu là người nói, đâu là nơi chốn.
- Nút là viên thuốc bo tròn hết cỡ, viền 2px.
- Thẻ, ô quyền, dòng đang chọn bo 14px.
- Công tắc là hình chữ nhật bo 7px, núm vuông bo 3px: cố ý cứng hơn phần còn lại, cho ra dáng công tắc trên bảng điện.

## Motion & Micro-interaction

Chỉ chuyển trạng thái: núm công tắc trượt, viền và nền đổi màu, trong 120ms ease-out. Menu và hộp thoại hiện lên trong 140ms. Chấm cam nhấp nháy khi agent đang trả lời là chuyển động lặp duy nhất. `prefers-reduced-motion` tắt hết.

## Voice & Content Strategy

- Tiếng Việt, giọng bạn làm chung nói với nhau: ngắn, rõ, không khoa trương, không emoji.
- Nhãn nút là động từ nói rõ việc sẽ xảy ra: "Thêm agent", "Hỏi cả phòng", "Bỏ ngoại lệ". Không dùng "OK".
- Gọi tên thống nhất: **agent**, **project**, **phòng**, **group**, **quyền**, **ngoại lệ**, **model**.
- Mỗi ô quyền có một câu nói rõ nó cho phép gì. Giới hạn thì nói thẳng ("Không chạy được lệnh").
- Chỗ trống thì nói cần làm gì tiếp ("Phòng này chưa có agent nào. Bấm “+ Thêm agent”…").
- Thay đổi ở trang Agents lưu ngay, và có dòng "Đã lưu lúc HH:MM".

## Components

- **Dòng thanh bên** (`.row`): dấu hiệu bên trái, tên và một dòng phụ, bên phải là chồng avatar thành viên hoặc chấm đang chạy. Đang chọn thì nền vàng viền mực.
- **Thẻ thành viên** (`.member`): viên thuốc trắng có avatar, tên, model bằng chữ mono. Bấm vào mở menu: đặt làm người trả lời chính, mở trang Agents, bỏ khỏi phòng.
- **Ô quyền** (`.tile`): thẻ có tên quyền, một câu mô tả, công tắc ở góc phải, chữ BẬT/TẮT ở đáy. Bật thì viền mực và núm cam. Cả ô là một nút.
- **Hàng chọn một** (`.seg`): các lựa chọn liền nhau trong một khung viền mực; cái đang chọn nền vàng. Dùng cho model và cho sáng/tối.
- **Nhóm ô lệnh git** (`.tiles-label`, `.tiles.three`): ba ô Commit, Push, Revert nằm thành một hàng riêng dưới bốn ô quyền về file, có nhãn mono in hoa "Lệnh git" và một câu nói rõ app chạy lệnh chứ không phải agent. Tách nhóm để nhìn là biết đây là loại quyền khác.
- **Chip quyền theo project** (`.pchip`): bảy quyền thu nhỏ trên một dòng cho từng project; chấm cam ở góc nghĩa là khác mặc định của agent.
- **Thẻ lệnh git** (`.gitact`): nằm dưới bong bóng của agent, mỗi lệnh một dòng: nhãn trạng thái mono in hoa (ĐÃ CHẠY, LỖI, CHỜ BẠN, ĐÃ BỎ, KHÔNG CHẠY), rồi một câu tóm tắt, chi tiết thì mở ra được. Lệnh đang chờ bạn (`.waiting`) thành thẻ có viền mực với hai nút "Push" và "Bỏ"; đây là chỗ duy nhất trong phòng chat cần bạn quyết định, nên chỉ nó được viền đậm.
- **Thẻ giao việc** (`.gitact.handoff`): nằm dưới bong bóng của Tổng Quản, cùng dáng với thẻ lệnh git. Nhãn trạng thái (ĐÃ GIAO, ĐÃ TRẢ LỜI, LỖI, KHÔNG GIAO), một dòng ai nhận và ở phòng nào, rồi lời nhờ (chữ nhạt, mở đầu bằng "NHỜ:"). Khi có trả lời thì hiện thành một bong bóng nhỏ (`.ho-reply`), kèm các thẻ lệnh git của nó (nút Push bấm được ngay tại đây) và nút "Mở phòng đó". Ở phòng nhận, tin nhắn được giao là bong bóng vàng của bạn, dòng giờ ghi thêm "giao qua Tổng Quản".
- **Bong bóng** (`.bubble`): của agent thì trắng, góc trên trái nhọn; của bạn thì vàng, canh phải, góc trên phải nhọn.
- **Dòng project trên bảng tiến độ** (`.bcard`, `.brow`): cả bảng là một danh sách, mỗi project một dòng với các cột thẳng hàng (tên và phiên gần nhất, nhánh, chip việc còn dang dở, lần cuối hoạt động). Bấm vào dòng thì nó mở ra tại chỗ, nền dòng ngả vàng nhạt: đường dẫn (dài thì cắt phía trước, giữ phần cuối), một hàng **ô số liệu** (`.stats`), rồi phiên Claude Code gần nhất. Mặc định mọi dòng đều gập, để bảng nhìn gọn.
- **Ô số liệu** (`.stat`): nhãn mono in hoa ở trên, giá trị đậm ở dưới, các ô liền nhau trong một khung viền mực như đồng hồ trên bảng điện. Giá trị bằng không thì chữ nhạt; còn việc dang dở (file chưa commit, commit chưa push) thì ô ngả cam.
- **Đoạn mở ra được**: câu hỏi, câu trả lời và danh sách file trong phần chi tiết chỉ hiện hai dòng đầu hoặc một dòng mời; bấm vào thì mở ra tại chỗ, không mở hộp thoại.
- **Chữ sửa tại chỗ** (`.title-input`): trông như chữ thường, rê chuột thì hiện viền, bấm vào thì thành ô nhập.

## Do's and Don'ts

- Nên giữ vàng cho "đang chọn" và cam cho "đang bật/đang chạy". Đừng dùng cam để trang trí.
- Nên để mỗi cài đặt của agent nằm ở trang Agents và lưu ngay. Đừng thêm hộp thoại có nút Lưu cho thứ chỉ là bật/tắt.
- Đừng cho project có model hay quyền: project là nơi chốn, model và quyền thuộc về agent.
- Đừng dùng emoji làm biểu tượng. Dùng chữ, hoặc ký hiệu chữ như `+`, `↻`.
- Đừng thêm kiểu bóng thứ hai hay màu thứ tư.
- Nên kiểm tra cả sáng lẫn tối trước khi coi là xong.
