package za.storenest.bankbridge

import android.content.Context
import android.content.pm.PackageManager
import java.security.MessageDigest

/** Each revision explicitly approves the complete set of CURRENT APK signers. */
data class PublisherRevision(val version: Int, val packageName: String, val signers: Set<String>)

class PublisherPolicy(private val approved: List<PublisherRevision>) {
    fun verify(pkg: String, actualPoster: String?, installedPackage: String, sameUid: Boolean,
               currentSigners: Set<String>): PublisherRevision? {
        if (pkg != actualPoster || pkg != installedPackage || !sameUid || currentSigners.isEmpty()) return null
        if (currentSigners.any { !it.matches(Regex("[0-9a-f]{64}")) }) return null
        return approved.singleOrNull { it.version > 0 && it.packageName == pkg && it.signers == currentSigners }
    }

    companion object {
        fun installed(context: Context, pkg: String): InstalledPublisher? {
            val info = context.packageManager.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES)
            val signatures = info.signingInfo?.apkContentsSigners ?: return null
            val uid = info.applicationInfo?.uid ?: return null
            return InstalledPublisher(info.packageName, uid, signatures.map { signature ->
                MessageDigest.getInstance("SHA-256").digest(signature.toByteArray())
                    .joinToString("") { "%02x".format(it) }
            }.toSet())
        }
    }
}

data class InstalledPublisher(val pkg: String, val uid: Int, val signers: Set<String>)
