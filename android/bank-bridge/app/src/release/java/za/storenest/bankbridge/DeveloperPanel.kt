package za.storenest.bankbridge

// Release builds have no developer entry point, generator or JSON input path.
object DeveloperPanel {
    fun link(@Suppress("UNUSED_PARAMETER") activity: BridgeActivity) = Unit
}
