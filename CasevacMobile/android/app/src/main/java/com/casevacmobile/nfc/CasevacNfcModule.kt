package com.casevacmobile.nfc

import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import android.os.Bundle
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors

/**
 * Patient card (MIFARE DESFire EV3) on the tablet's own NFC radio.
 *
 * Android reader mode, NFC-A only, no NDEF check: while JS has called
 * start(), a card held to the tablet goes straight to this module (no system
 * "new tag" screen). Each card is announced with CasevacNfcTag {uid}; JS then
 * sends raw APDUs with transceive(hex) — all DESFire logic, keys and crypto
 * stay in JS (services/card). close() releases the card.
 *
 * Reader mode needs a resumed activity: it is switched off on pause and back
 * on at resume while JS still wants it.
 */
class CasevacNfcModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

  companion object {
    const val NAME = "CasevacNfc"
    private const val TAG_EVENT = "CasevacNfcTag"
    /** DESFire commands with secure messaging can take a moment. */
    private const val TIMEOUT_MS = 3000
  }

  private val io = Executors.newSingleThreadExecutor()
  @Volatile private var wanted = false
  @Volatile private var isoDep: IsoDep? = null

  init {
    reactContext.addLifecycleEventListener(this)
  }

  override fun getName(): String = NAME

  private val adapter: NfcAdapter?
    get() = NfcAdapter.getDefaultAdapter(reactContext)

  private val callback =
    NfcAdapter.ReaderCallback { tag: Tag ->
      val dep = IsoDep.get(tag) ?: return@ReaderCallback
      try {
        isoDep?.let { runCatching { it.close() } }
        dep.connect()
        dep.timeout = TIMEOUT_MS
        isoDep = dep
        val map = Arguments.createMap()
        map.putString("uid", tag.id.joinToString("") { "%02X".format(it) })
        reactContext.emitDeviceEvent(TAG_EVENT, map)
      } catch (e: Exception) {
        runCatching { dep.close() }
      }
    }

  private fun enableReader() {
    val activity = reactContext.currentActivity ?: return
    val nfc = adapter ?: return
    activity.runOnUiThread {
      val extras = Bundle()
      extras.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 250)
      runCatching {
        nfc.enableReaderMode(
          activity,
          callback,
          NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK,
          extras,
        )
      }
    }
  }

  private fun disableReader() {
    val activity = reactContext.currentActivity ?: return
    val nfc = adapter ?: return
    activity.runOnUiThread { runCatching { nfc.disableReaderMode(activity) } }
  }

  /** READY · DISABLED (switched off in settings) · UNSUPPORTED (no NFC). */
  @ReactMethod
  fun state(promise: Promise) {
    val nfc = adapter
    promise.resolve(
      when {
        nfc == null -> "UNSUPPORTED"
        !nfc.isEnabled -> "DISABLED"
        else -> "READY"
      },
    )
  }

  @ReactMethod
  fun start(promise: Promise) {
    wanted = true
    enableReader()
    promise.resolve(null)
  }

  @ReactMethod
  fun stop(promise: Promise) {
    wanted = false
    disableReader()
    closeCard()
    promise.resolve(null)
  }

  @ReactMethod
  fun transceive(apduHex: String, promise: Promise) {
    io.execute {
      val dep = isoDep
      if (dep == null || !dep.isConnected) {
        promise.reject("TAG_LOST", "No card on the tablet.")
        return@execute
      }
      try {
        val apdu = ByteArray(apduHex.length / 2) {
          apduHex.substring(it * 2, it * 2 + 2).toInt(16).toByte()
        }
        val reply = dep.transceive(apdu)
        promise.resolve(reply.joinToString("") { "%02X".format(it) })
      } catch (e: Exception) {
        closeCard()
        promise.reject("TAG_LOST", e.message ?: "Card lost.")
      }
    }
  }

  @ReactMethod
  fun close(promise: Promise) {
    io.execute {
      closeCard()
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun openSettings() {
    val intent = Intent(Settings.ACTION_NFC_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { reactContext.startActivity(intent) }
  }

  private fun closeCard() {
    isoDep?.let { runCatching { it.close() } }
    isoDep = null
  }

  @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}

  @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) {}

  override fun onHostResume() {
    if (wanted) enableReader()
  }

  override fun onHostPause() {
    if (wanted) disableReader()
  }

  override fun onHostDestroy() {
    closeCard()
  }

  override fun invalidate() {
    wanted = false
    closeCard()
    reactContext.removeLifecycleEventListener(this)
    io.shutdown()
    super.invalidate()
  }
}
