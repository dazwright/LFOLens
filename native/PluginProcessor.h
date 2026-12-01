#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
#include <atomic>

/**
 * Unified LFO Lens MIDI FX processor (AU MIDI FX + VST3).
 * Streams lock-free outgoing MIDI CC modulation with an isolated MIDI Learn pulse,
 * observes incoming MIDI CC for DETECT, tracks host DAW tempo, and never scans disk
 * or hosts third-party plugins.
 */
class LFOLensAudioProcessor final : public juce::AudioProcessor
{
public:
    static constexpr int kMaxMidiCcSlots = 12;

    struct MidiCcSlotState
    {
        std::atomic<bool> active { false };
        std::atomic<int> channel { 1 };
        std::atomic<int> ccNumber { 74 };
        std::atomic<float> value01 { 0.5f };
    };

    struct IncomingMidiSnapshot
    {
        uint32_t seq { 0 };
        int channel { 1 };
        int cc { 0 };
        int value { 0 };
    };

    LFOLensAudioProcessor();
    ~LFOLensAudioProcessor() override;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported (const BusesLayout& layouts) const override;

    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override;

    const juce::String getName() const override;
    bool acceptsMidi() const override;
    bool producesMidi() const override;
    bool isMidiEffect() const override;
    double getTailLengthSeconds() const override;

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram (int index) override;
    const juce::String getProgramName (int index) override;
    void changeProgramName (int index, const juce::String& newName) override;

    void getStateInformation (juce::MemoryBlock& destData) override;
    void setStateInformation (const void* data, int sizeInBytes) override;

    // Lock-free MIDI CC output targets & Learn Pulse generator (audio-thread safe)
    void updateMidiCcSlot (int slotIndex, bool active, int channel, int ccNumber, float value01) noexcept;
    void clearUnusedMidiCcSlots (int activeCount) noexcept;
    void triggerMidiCcLearnPulse (int channel, int ccNumber) noexcept;
    void setManualMidiCcValue (int channel, int ccNumber, float value01) noexcept;

    // Live host telemetry read by the WebView editor timer
    double getHostBpm() const noexcept { return hostBpm.load (std::memory_order_relaxed); }
    IncomingMidiSnapshot getLastIncomingMidi() const noexcept;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

    juce::AudioProcessorValueTreeState apvts;
    double currentSampleRate { 44100.0 };

    // Real-time MIDI CC output state (completely lock-free, zero allocations)
    std::array<MidiCcSlotState, kMaxMidiCcSlots> midiCcSlots;
    std::array<int, kMaxMidiCcSlots> lastSentCcValues;
    std::array<int, kMaxMidiCcSlots> lastSentCcNumbers;
    std::array<int, kMaxMidiCcSlots> lastSentCcChannels;

    // Isolated MIDI CC Learn Pulse (sweeps a single CC cleanly for 1.2s so DAW MIDI Learn locks immediately)
    std::atomic<bool> pulseRequested { false };
    std::atomic<int> pulseChannel { 1 };
    std::atomic<int> pulseCcNumber { 74 };
    bool pulseActive { false };
    int pulseSamplesRemaining { 0 };
    int pulseTotalSamples { 1 };
    int pulseLastValue { -1 };

    // Immediate manual knob tweak CC send
    std::atomic<bool> manualCcPending { false };
    std::atomic<int> manualCcChannel { 1 };
    std::atomic<int> manualCcNumber { 74 };
    std::atomic<int> manualCcValue { 0 };

    // Incoming MIDI CC detector
    std::atomic<uint32_t> incomingMidiSeq { 0 };
    std::atomic<int> incomingMidiChannel { 1 };
    std::atomic<int> incomingMidiCc { 0 };
    std::atomic<int> incomingMidiValue { 0 };

    // Live DAW host tempo
    std::atomic<double> hostBpm { 120.0 };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessor)
};
