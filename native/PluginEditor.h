#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "PluginProcessor.h"
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

class LFOLensAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                          private juce::Timer
{
public:
    explicit LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef);
    ~LFOLensAudioProcessorEditor() override;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    struct EmbeddedAsset
    {
        std::vector<std::byte> bytes;
        juce::String mimeType;
    };

    void timerCallback() override;

    void handleWebRequest (const juce::var& message);
    void handleModFrame (const juce::var& message);
    void sendResponse (const juce::var& requestId,
                       bool ok,
                       const juce::var& data,
                       const juce::String& error = {});

    static juce::var createHostInfoVar();
    static juce::String createSandboxPolyfillScript();
    static juce::WebBrowserComponent::Options createWebViewOptions (LFOLensAudioProcessorEditor& editor);
    static const std::unordered_map<std::string, EmbeddedAsset>& getSharedWebAssets();
    static juce::String getMimeTypeForExtension (const juce::String& extension);
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url) const;

    LFOLensAudioProcessor& audioProcessor;
    juce::WebBrowserComponent webView;

    bool pageReady { false };
    uint32_t lastForwardedMidiSeq { 0 };
    double lastForwardedBpm { -1.0 };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LFOLensAudioProcessorEditor)
};
