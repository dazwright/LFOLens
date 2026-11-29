#include "PluginProcessor.h"
#include "PluginEditor.h"

LFOLensAudioProcessor::LFOLensAudioProcessor()
    : AudioProcessor (BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      apvts (*this, nullptr, "LFOLensState", createParameterLayout())
{
}

juce::AudioProcessorValueTreeState::ParameterLayout LFOLensAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "wetDry", 1 },
        "Wet / Dry",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "modDepth", 1 },
        "Mod Depth",
        juce::NormalisableRange<float> (0.0f, 2.0f, 0.01f),
        1.0f));

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "outputGain", 1 },
        "Output",
        juce::NormalisableRange<float> (0.0f, 1.0f, 0.001f),
        0.78f));

    return { params.begin(), params.end() };
}

const juce::String LFOLensAudioProcessor::getName() const
{
    return JucePlugin_Name;
}

bool LFOLensAudioProcessor::acceptsMidi() const
{
    return true;
}

bool LFOLensAudioProcessor::producesMidi() const
{
    return false;
}

bool LFOLensAudioProcessor::isMidiEffect() const
{
    return false;
}

double LFOLensAudioProcessor::getTailLengthSeconds() const
{
    return 0.0;
}

int LFOLensAudioProcessor::getNumPrograms()
{
    return 1;
}

int LFOLensAudioProcessor::getCurrentProgram()
{
    return 0;
}

void LFOLensAudioProcessor::setCurrentProgram (int index)
{
    juce::ignoreUnused (index);
}

const juce::String LFOLensAudioProcessor::getProgramName (int index)
{
    juce::ignoreUnused (index);
    return {};
}

void LFOLensAudioProcessor::changeProgramName (int index, const juce::String& newName)
{
    juce::ignoreUnused (index, newName);
}

void LFOLensAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    juce::ignoreUnused (sampleRate, samplesPerBlock);
    if (auto* gainParam = apvts.getRawParameterValue ("outputGain"))
        smoothedGain = gainParam->load (std::memory_order_relaxed);
}

void LFOLensAudioProcessor::releaseResources()
{
}

bool LFOLensAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto mainOut = layouts.getMainOutputChannelSet();
    if (mainOut != juce::AudioChannelSet::mono() && mainOut != juce::AudioChannelSet::stereo())
        return false;

    if (mainOut != layouts.getMainInputChannelSet())
        return false;

    return true;
}

void LFOLensAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer,
                                          juce::MidiBuffer& midiMessages)
{
    juce::ignoreUnused (midiMessages);
    juce::ScopedNoDenormals noDenormals;

    if (auto* playHead = getPlayHead())
    {
        if (const auto pos = playHead->getPosition())
        {
            if (const auto bpmOpt = pos->getBpm())
            {
                if (*bpmOpt >= 20.0 && *bpmOpt <= 300.0)
                    hostBpm.store (*bpmOpt, std::memory_order_relaxed);
            }
        }
    }

    const auto totalNumInputChannels = getTotalNumInputChannels();
    const auto totalNumOutputChannels = getTotalNumOutputChannels();

    for (auto ch = totalNumInputChannels; ch < totalNumOutputChannels; ++ch)
        buffer.clear (ch, 0, buffer.getNumSamples());

    const auto* gainParam = apvts.getRawParameterValue ("outputGain");
    const float targetGain = gainParam != nullptr
                                 ? gainParam->load (std::memory_order_relaxed)
                                 : 1.0f;

    const int numSamples = buffer.getNumSamples();
    if (numSamples > 0)
    {
        if (std::abs (targetGain - smoothedGain) > 1.0e-5f)
        {
            buffer.applyGainRamp (0, numSamples, smoothedGain, targetGain);
            smoothedGain = targetGain;
        }
        else if (std::abs (targetGain - 1.0f) > 1.0e-5f)
        {
            buffer.applyGain (targetGain);
        }
    }
}

bool LFOLensAudioProcessor::hasEditor() const
{
    return true;
}

juce::AudioProcessorEditor* LFOLensAudioProcessor::createEditor()
{
    return new LFOLensAudioProcessorEditor (*this);
}

void LFOLensAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    const auto state = apvts.copyState();
    if (const auto xml = state.createXml())
        copyXmlToBinary (*xml, destData);
}

void LFOLensAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (const auto xmlState = getXmlFromBinary (data, sizeInBytes))
    {
        if (xmlState->hasTagName (apvts.state.getType()))
            apvts.replaceState (juce::ValueTree::fromXml (*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new LFOLensAudioProcessor();
}
