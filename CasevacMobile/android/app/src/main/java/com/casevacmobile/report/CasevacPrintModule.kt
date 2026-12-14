package com.casevacmobile.report

import android.content.Context
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

/**
 * Opens Android's own print screen with a report page built in JS
 * (services/report/evacuationReport.ts). The medic prints it or saves it as a
 * PDF where they choose; the app itself writes no file.
 *
 * The page is laid out in a WebView that is never shown, runs no scripts and
 * may not use the network or files. It holds patient data, so it is destroyed
 * as soon as the print screen closes.
 */
class CasevacPrintModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val NAME = "CasevacPrint"
  }

  /** Must stay referenced until printing ends, or the page comes out empty. */
  private var page: WebView? = null

  override fun getName(): String = NAME

  @ReactMethod
  fun print(html: String, name: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      // The print screen can only be opened from an activity.
      val activity = reactContext.currentActivity
      val printer = activity?.getSystemService(Context.PRINT_SERVICE) as? PrintManager
      if (activity == null || printer == null) {
        promise.reject("UNAVAILABLE", "Printing is not available on this tablet.")
        return@runOnUiThread
      }
      try {
        closePage(page)
        val view = WebView(activity)
        page = view
        view.settings.apply {
          javaScriptEnabled = false
          blockNetworkLoads = true
          allowFileAccess = false
          allowContentAccess = false
        }
        var opened = false
        view.webViewClient =
          object : WebViewClient() {
            override fun onPageFinished(v: WebView, url: String?) {
              if (opened) return
              opened = true
              try {
                printer.print(
                  name,
                  ReportAdapter(v.createPrintDocumentAdapter(name)) { closePage(v) },
                  PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .build(),
                )
                promise.resolve(true)
              } catch (e: Exception) {
                closePage(v)
                promise.reject("PRINT_FAILED", e.message, e)
              }
            }
          }
        view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
      } catch (e: Exception) { // e.g. no WebView installed
        closePage(page)
        promise.reject("PRINT_FAILED", e.message, e)
      }
    }
  }

  private fun closePage(view: WebView?) {
    view?.destroy()
    if (page === view) page = null
  }

  /** The WebView's adapter, plus a call when the print screen has closed. */
  private class ReportAdapter(
    private val inner: PrintDocumentAdapter,
    private val onClosed: () -> Unit,
  ) : PrintDocumentAdapter() {
    override fun onStart() = inner.onStart()

    override fun onLayout(
      oldAttributes: PrintAttributes?,
      newAttributes: PrintAttributes?,
      cancellationSignal: CancellationSignal?,
      callback: LayoutResultCallback?,
      extras: Bundle?,
    ) = inner.onLayout(oldAttributes, newAttributes, cancellationSignal, callback, extras)

    override fun onWrite(
      pages: Array<out PageRange>?,
      destination: ParcelFileDescriptor?,
      cancellationSignal: CancellationSignal?,
      callback: WriteResultCallback?,
    ) = inner.onWrite(pages, destination, cancellationSignal, callback)

    override fun onFinish() {
      inner.onFinish()
      onClosed()
    }
  }
}
