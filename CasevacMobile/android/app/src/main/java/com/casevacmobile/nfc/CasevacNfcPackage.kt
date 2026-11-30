package com.casevacmobile.nfc

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers the patient-card NFC module (see CasevacNfcModule). */
class CasevacNfcPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == CasevacNfcModule.NAME) CasevacNfcModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
    ReactModuleInfoProvider {
      mapOf(
        CasevacNfcModule.NAME to
          ReactModuleInfo(
            CasevacNfcModule.NAME,
            CasevacNfcModule::class.java.name,
            false, // canOverrideExistingModule
            false, // needsEagerInit
            false, // isCxxModule
            false, // isTurboModule (legacy module, works through the interop layer)
          ),
      )
    }
}
