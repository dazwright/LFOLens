#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>
#include <atomic>
#include <memory>

class LFOLensAudioProcessor final : public juce::AudioProcessor
{
public:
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

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts; }
    juce::AudioPluginFormatManager& getFormatManager() noexcept { return formatManager; }
    juce::KnownPluginList& getKnownPluginList() noexcept { return knownPlugins; }

    static bool isSelfPlugin (const juce::PluginDescription& desc);
    static juce::File getPluginCacheFile();
    static juce::File getDeadMansPedalFile();

    void loadCachedPluginList();
    void saveCachedPluginList();
    void removeSelfFromKnownPlugins();

    bool loadHostedPlugin (const juce::String& identifier, juce::String& errorOut);
    void unloadHostedPlugin();
    void setHostedPluginBypass (bool bypassed) noexcept;
    bool isHostedPluginBypassed() const noexcept { return hostedPluginBypassed.load (std::memory_order_relaxed); }
    juce::AudioPluginInstance* getHostedPluginRaw() noexcept { return hostedPlugin.get(); }
    juce::CriticalSection& getHostedPluginLock() noexcept { return hostedPluginLock; }

    juce::String setHostedParameterValue (int paramIndex, float norm01);

    juce::var serializeKnownPlugins() const;
    juce::var serializeActiveHostedPlugin() const;

    // Real-time DSP controls synced from WebView UI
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

    // Live audio telemetry read by editor timer
    double getHostBpm() const noexcept { return hostBpm.load (std::memory_order_relaxed); }
    float getVuLeft() const noexcept { return vuLeft.load (std::memory_order_relaxed); }
    float getVuRight() const noexcept { return vuRight.load (std::memory_order_relaxed); }
    bool getPeakLeft() const noexcept { return peakLeft.load (std::memory_order_relaxed); }
    bool getPeakRight() const noexcept { return peakRight.load (std::memory_order_relaxed); }

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

    juce::AudioProcessorValueTreeState apvts;
    juce::AudioPluginFormatManager formatManager;
    juce::KnownPluginList knownPlugins;

    mutable juce::CriticalSection hostedPluginLock;
    std::unique_ptr<juce::AudioPluginInstance> hostedPlugin;
    juce::PluginDescription hostedPluginDesc;
    std::atomic<bool> hostedPluginBypassed { false };

    double currentSampleRate = 44100.0;
    int currentBlockSize = 512;

    juce::AudioBuffer<float> dryBuffer;
    juce::dsp::StateVariableTPTFilter<float> svfFilter;

    // Lock-free DSP parameter atomics
    std::atomic<bool> filterEnabled { false };
    std::atomic<int> filterMode { 0 }; // 0=LP, 1=BP, 2=HP
    std::atomic<float> filterCutoffNorm { 0.56f };
    std::atomic<float> filterResoNorm { 0.34f };
    std::atomic<float> filterDriveNorm { 0.14f };

    std::atomic<bool> gateEnabled { false };
    std::atomic<float> gateDepthNorm { 0.78f };
    std::atomic<float> gateFloorNorm { 0.16f };

    std::atomic<bool> panEnabled { false };
    std::atomic<float> panPosNorm { 0.5f };
    std::atomic<float> panWidthNorm { 0.82f };

    std::atomic<float> wetDryMix { 1.0f };
    std::atomic<float> outputGain { 0.78f };
    float smoothedGain = 0.78f;

    // Live telemetry atomics
    std::atomic<double> hostBpm { 108.0 };
    std::atomic<float> vuLeft { 0.0f };
    std::atomic<float> vuRight { 0.0f };
    std::atomic<bool> peakLeft { false };
    std::atomic<bool> peakRight { false };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessor)
};
