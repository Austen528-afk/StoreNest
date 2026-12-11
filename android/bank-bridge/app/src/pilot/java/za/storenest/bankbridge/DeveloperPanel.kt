package za.storenest.bankbridge

import android.content.Intent

object DeveloperPanel {
    fun link(activity: BridgeActivity) {
        activity.button("USB pilot enrollment") {
            activity.startActivity(Intent(activity, PilotEnrollmentActivity::class.java))
        }
    }
}
