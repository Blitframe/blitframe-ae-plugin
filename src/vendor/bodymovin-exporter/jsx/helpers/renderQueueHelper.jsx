/*jslint vars: true, plusplus: true, devel: true, nomen: true, regexp: true, indent: 4, maxerr: 50 */
/*global Folder, File, $, app, RQItemStatus, PREFType */
$.__bodymovin.bm_renderQueueHelper = (function () {
    var ob = {};
    var lastRenderSecond = -1;

    // AE names render logs to the second. Only a second render can collide with the previous log.
    function deferRender(retry) {
        var now = new Date().getTime();
        if (Math.floor(now / 1000) !== lastRenderSecond) {
            return false;
        }
        app.scheduleTask(retry, 1000 - (now % 1000), false);
        return true;
    }

    function disablePreference(section, key) {
        try {
            var type = PREFType.PREF_Type_MACHINE_INDEPENDENT;
            var original = app.preferences.getPrefAsLong(section, key, type);
            if (original) {
                app.preferences.savePrefAsLong(section, key, 0, type);
                return function() {
                    try {
                        app.preferences.savePrefAsLong(section, key, original, type);
                    } catch (err) {}
                };
            }
        } catch (err) {}
        return function() {};
    }

    // Only touch the user's queue and preferences while AE renders this item.
    function render(item, audioFile) {
        var queue = app.project.renderQueue;
        var paused = [];
        var restoreSound = disablePreference("Misc Section", "Play sound when render finishes");
        var restoreAutoSave = disablePreference("Auto Save", "Enable Auto Save RQ2");
        var i;
        try {
            item.render = false;
            for (i = 1; i <= queue.numItems; i++) {
                var other = queue.item(i);
                if (other.status === RQItemStatus.QUEUED) {
                    paused.push(other);
                    other.render = false;
                }
            }
            item.render = true;
            // AE can restore the MP3 template's saved path when the item is re-enabled.
            if (audioFile) {
                item.outputModule(1).file = audioFile;
            }
            queue.render();
            lastRenderSecond = Math.floor(new Date().getTime() / 1000);
        } finally {
            for (i = 0; i < paused.length; i++) {
                try {
                    paused[i].render = true;
                } catch (err) {}
            }
            restoreSound();
            restoreAutoSave();
        }
    }
    
    function renderQueueIsBusy() {
        for (var i = 1; i <= app.project.renderQueue.numItems; i++) {
            if (app.project.renderQueue.item(i).status == RQItemStatus.RENDERING) {
                return true;
            }
        }
        return false;
    }

    ob.deferRender = deferRender;
    ob.render = render;
    ob.renderQueueIsBusy = renderQueueIsBusy;

    return ob;
}());
