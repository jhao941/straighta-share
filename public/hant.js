// 首选语言是繁体时，把页面上的简体换成繁体。台湾、香港、澳门共用一份，用词以两地都看得懂为准。
// 键是页面里的整段文字；增删文案要同时改这里，test/language.test.ts 会检查有没有遗漏。
(function(){
  var TEXT={
    // 落地页。「檢視」「打開」「貼上並前往」是 iOS 按钮的繁体名称，不能照字面转换。
    "课表分享":"課表分享",
    "一只小猫在挥手":"一隻小貓在揮手",
    "你收到了一份课表":"你收到了一份課表",
    "轻点卡片上的":"點一下卡片上的",
    "“查看”，":"「檢視」，",
    "无需安装 App。":"無需安裝 App。",
    "请在 Safari 中查看。":"請在 Safari 中查看。",
    "请用 iPhone 或 iPad 查看。":"請用 iPhone 或 iPad 查看。",
    "请用 iPhone 或 iPad":"請用 iPhone 或 iPad",
    "打开这个链接。":"打開這個連結。",
    "这份课表的二维码":"這份課表的 QR Code",
    "打开相机，对准二维码。":"打開相機，對準 QR Code。",
    "复制链接":"複製連結",
    "已复制":"已複製",
    "无法复制，请长按下方链接":"無法複製，請長按下方連結",
    "打开 Safari，":"打開 Safari，",
    "长按地址栏，":"長按網址列，",
    "选择“粘贴并前往”。":"選擇「貼上並前往」。",
    "没有看到卡片？":"沒有看到卡片？",
    "回到页面顶部并下拉，":"回到頁面頂部並下拉，",
    "轻点横幅中的“打开”。":"點一下橫幅中的「打開」。",
    "如果没有显示课表，":"如果沒有顯示課表，",
    "请先":"請先",
    "更新满绩课表":"更新滿績課表",
    "显示“分享链接已失效”？":"顯示「分享連結已失效」？",
    "分享的课表只保留":"分享的課表只保留",
    "72 小时，":"72 小時，",
    "请让对方重新分享。":"請讓對方重新分享。",
    "轻点右上角的菜单":"點一下右上角的選單",
    "选择":"選擇",
    "用默认浏览器打开":"用預設瀏覽器打開",
    "举报":"檢舉",
    // 举报页
    "举报课表":"檢舉課表",
    "举报这份课表":"檢舉這份課表",
    "开发者会核实内容，":"開發者會核實內容，",
    "如有违规将停用":"如有違規將停用",
    "这个链接。":"這個連結。",
    "分享者不会知道举报人是谁。":"分享者不會知道檢舉人是誰。",
    "举报原因":"檢舉原因",
    "辱骂或骚扰":"辱罵或騷擾",
    "色情低俗":"色情低俗",
    "泄露他人隐私":"洩漏他人隱私",
    "其他":"其他",
    "提交举报":"送出檢舉",
    "已收到举报":"已收到檢舉",
    "感谢反馈，开发者会尽快核实。":"感謝回饋，開發者會盡快核實。",
    "没有找到要举报的课表。请打开分享链接，选择页面底部的“举报”。":"沒有找到要檢舉的課表。請打開分享連結，選擇頁面底部的「檢舉」。",
    "这个链接已失效，无需举报。":"這個連結已失效，無需檢舉。",
    "提交次数过多，请稍后再试。":"送出次數過多，請稍後再試。",
    "无法提交举报，请稍后再试。":"無法送出檢舉，請稍後再試。",
    "无法提交举报，请检查网络连接后重试。":"無法送出檢舉，請檢查網路連線後重試。"
  };
  // 按用户排的顺序看第一个中文；`zh-Hans-HK` 是在香港用简体。
  var chinese=[].concat(navigator.languages||[],navigator.language||[]).filter(function(tag){return /^(zh|yue)\b/i.test(tag)})[0]||"";
  var hant=!/hans/i.test(chinese)&&/hant|-(tw|hk|mo)\b/i.test(chinese);
  /** 脚本里动态显示的文字。 */
  window.localized=function(text){return hant&&TEXT[text]||text};
  window.localized.table=TEXT;
  /** 换掉已经写在页面上的文字。紧跟在正文后面调用，赶在第一次绘制之前。 */
  window.localizePage=function(){
    if(!hant)return;
    document.documentElement.lang="zh-Hant";
    document.title=localized(document.title);
    var nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),node;
    while((node=nodes.nextNode())){
      var text=node.nodeValue.trim();
      if(TEXT[text])node.nodeValue=node.nodeValue.replace(text,TEXT[text]);
    }
    document.querySelectorAll("[aria-label]").forEach(function(item){
      item.setAttribute("aria-label",localized(item.getAttribute("aria-label")));
    });
  };
})();
