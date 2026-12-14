package com.casevacmobile.transfer

import com.casevacmobile.report.CasevacPrintModule
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers the app's own modules: Bluetooth handover and report printing. */
class CasevacTransferPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    when (name) {
      CasevacBluetoothModule.NAME -> CasevacBluetoothModule(reactContext)
      CasevacPrintModule.NAME -> CasevacPrintModule(reactContext)
      else -> null
    }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
    ReactModuleInfoProvider {
      mapOf(
        CasevacBluetoothModule.NAME to
          ReactModuleInfo(
            CasevacBluetoothModule.NAME,
            CasevacBluetoothModule::class.java.name,
            false, // canOverrideExistingModule
            false, // needsEagerInit
            false, // isCxxModule
            false, // isTurboModule (legacy module, works through the interop layer)
          ),
        CasevacPrintModule.NAME to
          ReactModuleInfo(
            CasevacPrintModule.NAME,
            CasevacPrintModule::class.java.name,
            false,
            false,
            false,
            false,
          ),
      )
    }
}
