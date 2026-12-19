// Mỗi API một dòng. Thêm/xóa API ngay trong khung shops bên dưới.
// Cú pháp: API_KEY hoặc API_KEY|ID_POS
// Có ID POS: tìm đúng cửa hàng. Không có ID: tự tìm những POS được key cấp quyền.
// Dòng bắt đầu bằng # được bỏ qua.
window.VIFON_CONFIG = {
  autoRefresh: true,
  proxyUrl: '',
  shops: `
52ddc8c16387b790c7614256cc9f46e8|1022161276
# Dán API của các shop khác ở dòng dưới, mỗi dòng một key.
# API_KEY_CUA_SHOP_2
# API_KEY_CUA_SHOP_3
`
};
