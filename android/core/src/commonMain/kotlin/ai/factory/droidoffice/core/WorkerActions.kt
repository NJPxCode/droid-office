package ai.factory.droidoffice.core

import kotlinx.coroutines.CancellationException

val WorktreeState.risky: Boolean get() = error != null || dirty > 0 || unpushed > 0

object WorkerActions {
    data class Cleanup(val value: String, val canConfirm: Boolean)

    fun cleanup(state: WorktreeState?, choice: String?, suggestDelete: Boolean): Cleanup {
        val value = choice ?: if (suggestDelete && state?.risky == false) "all" else "keep"
        val checked = state != null && (!suggestDelete || state.error == null)
        return Cleanup(value, canConfirm = value == "keep" || checked)
    }

    /** An uncertain send is never replayed. Always release the dialog, even on cancellation. */
    suspend fun confirm(onFinished: () -> Unit, send: suspend () -> ServerMsg.ActionResult?): ServerMsg.ActionResult? = try {
        send()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    } finally {
        onFinished()
    }

    /** Mirrors src/shared/worker-fork.ts; capacity and filesystem checks stay with the office. */
    fun forkRefusal(w: WorkerInfo): String? = when {
        w.kind != "agent" || w.remote || w.isSsh -> "Only local Droid workers can be forked"
        w.lost != null -> "Restore its missing worktree before forking"
        w.sessionId.isNullOrBlank() -> "Wait for its Droid session to start before forking"
        w.state != WorkerStatus.Idle && w.state != WorkerStatus.Done -> "Wait until its turn ends before forking"
        w.prOpening -> "Wait for its pull request to finish opening"
        else -> null
    }
}
