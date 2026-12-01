#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <atomic>

/**
 * Single unified LFO Lens AU/VST3 processor.
 * Runs internal stereo Filter/Gate/Pan DSP, streams lock-free MIDI CC output
 * with an isolated Learn Pulse, exposes 6 host-readable LFO output parameters,
 * and never performs disk scanning or third-party plugin hosting.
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

    // Internal LFO Lens DSP parameters driven by the WebView modulation engine
    void setDspConfig (bool filterOn,
                       int filterModeIdx,
                       bool gateOn,
                       bool panOn,
                       float wetDry,
                       float outGain) noexcept;

    void setModulatedInternalParams (float filterCutoffNorm,
                                     float filterResoNorm,
                                     float filterDriveNorm,
                                     float gateDepthNorm,
                                     float gateFloorNorm,
                                     float panPosNorm,
                                     float panWidthNorm) noexcept;

    // Updates host-readable LFO 1..6 output parameters (0..1) for DAWs supporting parameter linking
    void setHostLfoOutputs (const std::array<float, 6>& values01);

    // Lock-free MIDI CC output targets & Learn Pulse generator (audio-thread safe)
    void updateMidiCcSlot (int slotIndex, bool active, int channel, int ccNumber, float value01) noexcept;
    void clearUnusedMidiCcSlots (int activeCount) noexcept;
    void triggerMidiCcLearnPulse (int channel, int ccNumber) noexcept;
    void setManualMidiCcValue (int channel, int ccNumber, float value01) noexcept;

    // Live telemetry read by the WebView editor timer
    double getHostBpm() const noexcept { return hostBpm.load (std::memory_order_relaxed); }
    float getVuLeft() const noexcept { return vuLeft.load (std::memory_order_relaxed); }
    float getVuRight() const noexcept { return vuRight.load (std::memory_order_relaxed); }
    bool getPeakLeft() const noexcept { return peakLeft.load (std::memory_order_relaxed); }
    bool getPeakRight() const noexcept { return peakRight.load (std::memory_order_relaxed); }
    IncomingMidiSnapshot getLastIncomingMidi() const noexcept;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

    juce::AudioProcessorValueTreeState apvts;
    std::array<juce::RangedAudioParameter*, 6> hostLfoOutParams { nullptr, nullptr, nullptr, nullptr, nullptr, nullptr };

    double currentSampleRate { 44100.0 };
    int currentBlockSize { 512 };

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

    // Internal LFO Lens DSP state
    std::atomic<bool> filterEnabled { false };
    std::atomic<int> filterMode { 0 }; // 0=LP, 1=BP, 2=HP
    std::atomic<bool> gateEnabled { false };
    std::atomic<bool> panEnabled { false };
    std::atomic<float> wetDryMix { 1.0f };
    std::atomic<float> outputGain { 0.78f };

    std::atomic<float> filterCutoffNorm { 0.56f };
    std::atomic<float> filterResoNorm { 0.34f };
    std::atomic<float> filterDriveNorm { 0.14f };
    std::atomic<float> gateDepthNorm { 0.78f };
    std::atomic<float> gateFloorNorm { 0.16f };
    std::atomic<float> panPosNorm { 0.5f };
    std::atomic<float> panWidthNorm { 0.82f };

    juce::dsp::StateVariableTPTFilter<float> svfFilter;
    juce::AudioBuffer<float> dryBuffer;
    float smoothedGain { 0.78f };

    // Live telemetry atomics
    std::atomic<double> hostBpm { 120.0 };
    std::atomic<float> vuLeft { 0.0f };
    std::atomic<float> vuRight { 0.0f };
    std::atomic<bool> peakLeft { false };
    std::atomic<bool> peakRight { false };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessor)
};
