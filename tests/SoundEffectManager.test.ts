import SoundEffectManager from '../src/SoundEffectManager';

// Mock DynamicAudioMixer
const mockPlayer = {
    addStream: jest.fn(),
    removeStream: jest.fn(),
    stopById: jest.fn(),
    pauseById: jest.fn().mockReturnValue(false),
    playById: jest.fn().mockReturnValue(true),
};

describe('SoundEffectManager', () => {
    let seManager: SoundEffectManager;

    beforeEach(() => {
        seManager = new SoundEffectManager('test-guild-id');
        seManager.player = mockPlayer as any;
        jest.clearAllMocks();
    });

    describe('constructor', () => {
        it('should initialize with empty state', () => {
            const manager = new SoundEffectManager('guild-123');
            expect(manager.guildId).toBe('guild-123');
            expect(manager.effects).toEqual([]);
        });
    });

    describe('add', () => {
        it('should add a sound effect', () => {
            seManager.add('https://example.com/audio.mp3', 'test-effect');

            expect(seManager.effects.length).toBe(1);
            expect(seManager.effects[0].name).toBe('test-effect');
            expect(seManager.effects[0].url).toBe('https://example.com/audio.mp3');
            expect(seManager.effects[0].loop).toBe(false);
        });

        it('should add effect with loop enabled', () => {
            seManager.add('https://example.com/audio.mp3', 'looping-effect', true);

            expect(seManager.effects[0].loop).toBe(true);
        });

        it('should add multiple effects', () => {
            seManager.add('url1', 'effect1');
            seManager.add('url2', 'effect2');
            seManager.add('url3', 'effect3');

            expect(seManager.effects.length).toBe(3);
        });
    });

    describe('remove', () => {
        it('should remove an effect by name', () => {
            seManager.add('url1', 'effect1');
            seManager.add('url2', 'effect2');

            const removed = seManager.remove('effect1');

            expect(removed.length).toBe(1);
            expect(removed[0].name).toBe('effect1');
            expect(seManager.effects.length).toBe(1);
            expect(seManager.effects[0].name).toBe('effect2');
        });

        it('should throw error when effect not found', () => {
            expect(() => seManager.remove('nonexistent')).toThrow('Effect Manager | Effect not found');
        });
    });

    describe('play', () => {
        it('should play an effect by name', () => {
            seManager.add('https://example.com/audio.mp3', 'test-effect');

            seManager.play('test-effect');

            expect(seManager.effects[0].isPlaying).toBe(true);
            expect(mockPlayer.addStream).toHaveBeenCalledWith(
                'https://example.com/audio.mp3',
                'effecttest-effect',
                false,
                100,
            );
        });

        it('should play effect with loop setting', () => {
            seManager.add('https://example.com/audio.mp3', 'looping-effect', true);

            seManager.play('looping-effect');

            expect(mockPlayer.addStream).toHaveBeenCalledWith(
                'https://example.com/audio.mp3',
                'effectlooping-effect',
                true,
                100,
            );
        });

        it('should throw error when no player is available', () => {
            seManager.player = undefined;
            seManager.add('url', 'effect');

            expect(() => seManager.play('effect')).toThrow('Effect Manager | No player available');
        });

        it('should throw error when effect not found', () => {
            expect(() => seManager.play('nonexistent')).toThrow('Effect Manager | Effect not found');
        });
    });

    describe('playFromUrl - direct URL playback', () => {
        it('should play directly from URL', () => {
            seManager.playFromUrl('https://example.com/direct.mp3');

            expect(mockPlayer.addStream).toHaveBeenCalledWith(
                'https://example.com/direct.mp3',
                'effecthttps://example.com/direct.mp3',
                false,
            );
        });

        it('should play from URL with loop', () => {
            seManager.playFromUrl('https://example.com/direct.mp3', true);

            expect(mockPlayer.addStream).toHaveBeenCalledWith(
                'https://example.com/direct.mp3',
                'effecthttps://example.com/direct.mp3',
                true,
            );
        });

        it('should throw error when no player is available', () => {
            seManager.player = undefined;

            expect(() => seManager.playFromUrl('url')).toThrow('Effect Manager | No player available');
        });

        it('should not add effect to effects list when playing from URL', () => {
            seManager.playFromUrl('https://example.com/direct.mp3');

            expect(seManager.effects.length).toBe(0);
        });
    });

    describe('stop', () => {
        it('should stop a playing effect', () => {
            seManager.add('url', 'effect');
            seManager.play('effect');

            seManager.stop('effect');

            expect(mockPlayer.stopById).toHaveBeenCalledWith('effecteffect');
            expect(seManager.effects[0].isPlaying).toBe(false);
        });

        it('should do nothing if effect is not playing', () => {
            seManager.add('url', 'effect');
            // Don't play it

            seManager.stop('effect');

            expect(mockPlayer.stopById).not.toHaveBeenCalled();
        });

        it('should warn and not crash when effect not found', () => {
            // This should not throw
            expect(() => seManager.stop('nonexistent')).not.toThrow();
        });

        it('should throw error when no player is available', () => {
            seManager.player = undefined;

            expect(() => seManager.stop('effect')).toThrow('Effect Manager | No player available');
        });
    });

    describe('togglePause', () => {
        it('should pause a playing effect', () => {
            seManager.add('url', 'effect');
            seManager.play('effect'); // isPlaying = true

            const result = seManager.togglePause('effect');

            expect(result).toBe(false);
            expect(mockPlayer.pauseById).toHaveBeenCalledWith('effecteffect');
        });

        it('should resume a paused effect', () => {
            seManager.add('url', 'effect');
            seManager.effects[0].isPlaying = false; // Simulate paused state

            const result = seManager.togglePause('effect');

            expect(result).toBe(true);
            expect(mockPlayer.playById).toHaveBeenCalledWith('effecteffect');
        });

        it('should throw error when no player is available', () => {
            seManager.player = undefined;

            expect(() => seManager.togglePause('effect')).toThrow('Effect Manager | Unable to pause, no player created');
        });

        it('should throw error when effect not found', () => {
            expect(() => seManager.togglePause('nonexistent')).toThrow('Effect Manager | Effect not found');
        });
    });

    describe('toggleLoop', () => {
        it('should toggle loop on', () => {
            seManager.add('url', 'effect', false);

            const result = seManager.toggleLoop('effect');

            expect(result).toBe(true);
            expect(seManager.effects[0].loop).toBe(true);
        });

        it('should toggle loop off', () => {
            seManager.add('url', 'effect', true);

            const result = seManager.toggleLoop('effect');

            expect(result).toBe(false);
            expect(seManager.effects[0].loop).toBe(false);
        });

        it('should throw error when effect not found', () => {
            expect(() => seManager.toggleLoop('nonexistent')).toThrow('Effect Manager | Effect not found');
        });
    });

    describe('isCurrentlyPlaying', () => {
        it('should return true when effect is playing', () => {
            seManager.add('url', 'effect');
            seManager.play('effect');

            expect(seManager.isCurrentlyPlaying('effect')).toBe(true);
        });

        it('should return false when effect is not playing', () => {
            seManager.add('url', 'effect');

            expect(seManager.isCurrentlyPlaying('effect')).toBe(false);
        });

        it('should return false when effect does not exist', () => {
            expect(seManager.isCurrentlyPlaying('nonexistent')).toBe(false);
        });
    });

    describe('list', () => {
        it('should return formatted list of effects', () => {
            seManager.add('url1', 'effect1');
            seManager.add('url2', 'effect2', true);
            seManager.play('effect1');

            const list = seManager.list();

            expect(list.length).toBe(2);
            expect(list[0]).toContain('1:');
            expect(list[0]).toContain('effect1');
            expect(list[1]).toContain('2:');
            expect(list[1]).toContain('effect2');
        });

        it('should return empty array when no effects', () => {
            expect(seManager.list()).toEqual([]);
        });
    });

    describe('clear', () => {
        it('should clear all effects', () => {
            seManager.add('url1', 'effect1');
            seManager.add('url2', 'effect2');

            seManager.clear();

            expect(seManager.effects).toEqual([]);
        });
    });

    describe('save and load', () => {
        it('should save and load state correctly', async () => {
            seManager.add('someUrl', 'someName', true);
            expect(seManager.effects.length).toBe(1);

            await seManager.save();

            seManager.remove('someName');
            expect(seManager.effects.length).toBe(0);

            await seManager.load();

            expect(seManager.effects.length).toBe(1);
            expect(seManager.effects[0].name).toBe('someName');
            expect(seManager.effects[0].loop).toBe(true);
            expect(seManager.effects[0].isPlaying).toBe(false); // Should reset isPlaying on load
        });

        it('should preserve multiple effects on save/load', async () => {
            seManager.add('url1', 'effect1', false);
            seManager.add('url2', 'effect2', true);
            seManager.add('url3', 'effect3', false);

            await seManager.save();
            seManager.clear();
            await seManager.load();

            expect(seManager.effects.length).toBe(3);
            expect(seManager.effects[0].name).toBe('effect1');
            expect(seManager.effects[1].name).toBe('effect2');
            expect(seManager.effects[1].loop).toBe(true);
            expect(seManager.effects[2].name).toBe('effect3');
        });
    });
});
