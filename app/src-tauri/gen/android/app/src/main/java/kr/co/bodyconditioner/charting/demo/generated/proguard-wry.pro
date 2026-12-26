# THIS FILE IS AUTO-GENERATED. DO NOT MODIFY!!

# Copyright 2020-2023 Tauri Programme within The Commons Conservancy
# SPDX-License-Identifier: Apache-2.0
# SPDX-License-Identifier: MIT

-keep class kr.co.bodyconditioner.charting.demo.* {
  native <methods>;
}

-keep class kr.co.bodyconditioner.charting.demo.WryActivity {
  public <init>(...);

  void setWebView(kr.co.bodyconditioner.charting.demo.RustWebView);
  java.lang.Class getAppClass(...);
  int getId();
  java.lang.String getVersion();
  int startActivity(...);
}

-keep class kr.co.bodyconditioner.charting.demo.Ipc {
  public <init>(...);

  @android.webkit.JavascriptInterface public <methods>;
}

-keep class kr.co.bodyconditioner.charting.demo.RustWebView {
  public <init>(...);

  void loadUrlMainThread(...);
  void loadHTMLMainThread(...);
  void evalScript(...);
}

-keep class kr.co.bodyconditioner.charting.demo.RustWebChromeClient,kr.co.bodyconditioner.charting.demo.RustWebViewClient {
  public <init>(...);
}
