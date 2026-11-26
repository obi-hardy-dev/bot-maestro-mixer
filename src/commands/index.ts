import * as ping from './ping';
import { volume } from './volume';
import { scene } from './scene';
import { project } from './project';
import { soundboard } from './soundboard';
import { join,
    leave,
    stop,
    add,
    remove,
    listtracks,
    togglepause,
    playurl,
    toggleloop ,
    prev,
    next,
    play }  from './musicplayer';

import {
    addeffect,
    removeeffect,
    toggleloopeffect,
    togglefadeeffect,
    stopeffect,
    togglepauseeffect,
    playurleffect,
    playeffect,
    listeffects } from './soundeffects';
import {
    showcontrols,
    clear,
    clearcache,
} from './management';

export default {
    ping,
    join,
    leave,
    stop,
    add,
    remove,
    listtracks,
    togglepause,
    toggleloop,
    prev,
    next,
    play,
    playurl,
    addeffect,
    stopeffect,
    removeeffect,
    togglepauseeffect,
    toggleloopeffect,
    togglefadeeffect,
    playurleffect,
    playeffect,
    listeffects,
    showcontrols,
    soundboard,
    clear,
    clearcache,
    volume,
    scene,
    project,
};

