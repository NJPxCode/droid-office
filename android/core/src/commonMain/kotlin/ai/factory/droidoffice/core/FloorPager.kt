package ai.factory.droidoffice.core
object FloorPager {
    fun page(ids: List<String>, floorId: String?): Int? = ids.indexOf(floorId).takeIf { it >= 0 }
    fun request(ids: List<String>, page: Int, floorId: String?, requested: String?): String? = ids.getOrNull(page)?.takeIf { it != (requested ?: floorId) }
    fun follows(floorId: String?, requested: String?): Boolean = requested == null || requested == floorId
    fun workers(floor: FloorInfo, current: String?, workers: Map<String, WorkerInfo>, building: Map<String, Map<String, WorkerInfo>>): Collection<WorkerInfo>? =
        if (floor.id == current) workers.values else building[floor.id]?.values ?: emptyList<WorkerInfo>().takeIf { floor.workers == 0 }
    fun pulls(floor: FloorInfo, current: String?, pulls: List<GhPull>, building: Map<String, List<GhPull>>): List<GhPull> = if (floor.id == current) pulls else building[floor.id].orEmpty()
}
